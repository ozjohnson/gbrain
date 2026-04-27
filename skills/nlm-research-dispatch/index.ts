import type { BrainEngine } from '../../src/core/engine.ts';
import { MinionQueue } from '../../src/core/minions/queue.ts';
import { nlmHealth } from '../../src/lib/nlm/health.ts';
import {
  nlmNotebookCreate,
  nlmNotebookList,
  nlmNotebookDelete,
  nlmNotebookAddUrl,
  nlmNotebookAddText,
  nlmNotebookAddDrive,
  nlmResearchStart,
  nlmCrossNotebookQuery,
} from '../../src/lib/nlm/mcp-tools.ts';
import { reserveBudget, commitBudget, refundBudget } from '../../src/lib/nlm/budget.ts';
import type { DispatchInput, DispatchResult, NlmMinionData } from '../../src/lib/nlm/types.ts';
import { NLM_NOTEBOOK_SOURCE_CAP } from '../../src/lib/nlm/types.ts';
import { logDecision } from '../../../lib/decisions.ts';

/**
 * Dispatches a research task to NotebookLM.
 *
 * Decisions (see skills/nlm-research-dispatch/SKILL.md at repo root):
 *   - Default notebook_strategy: 'new'. Reuse only on explicit request.
 *   - Reuse path runs a capacity precheck and refuses if the notebook is at/
 *     over NLM's per-notebook source cap.
 *   - Pre-dispatch short-circuit: if synthesis_inputs.supporting_notebook_ids
 *     is set OR a notebook_family is given, run cross_notebook_query first;
 *     return a synthesis-ready result without burning research budget.
 *   - On failure, any partially-created notebook is deleted to avoid leaks.
 *   - Either writes exactly one minion row + one decisions.jsonl entry, or
 *     returns an error with no side effects beyond a failure log.
 */
export async function dispatch(engine: BrainEngine, input: DispatchInput): Promise<DispatchResult> {
  const start = Date.now();
  const surface = input.requester === 'scheduler' ? 'cron' : 'antigravity';

  // 1. Health Check
  const health = await nlmHealth();
  if (!health.ok) {
    await logDecision({
      surface, skill: 'nlm-research-dispatch', kind: 'error',
      input: { topic: input.topic },
      outcome: 'failed',
      notes: `auth check failed: ${health.reason}`,
    });
    return { ok: false, reason: 'auth', detail: health.reason };
  }

  // 2. Budget Reservation
  const pool = input.requester === 'scheduler' ? 'scheduled-refresh' : 'user-interactive';
  const reservationId = await reserveBudget(engine, pool, 1);
  if (!reservationId) {
    await logDecision({
      surface, skill: 'nlm-research-dispatch', kind: 'skip',
      input: { topic: input.topic },
      outcome: 'failed',
      notes: `budget exhausted: pool=${pool}`,
    });
    return { ok: false, reason: 'budget-exhausted', detail: `Pool ${pool} is empty` };
  }

  // Tracks a notebook we created in this dispatch so we can delete it on
  // failure (avoid orphan-notebook leaks on NLM).
  let createdNotebookId: string | undefined;

  try {
    // 3. Resolve notebook per strategy
    const strategy = input.notebook_strategy ?? 'new';
    let notebook_id: string | undefined;
    let strategyTaken: 'new' | 'reuse' = 'new';

    if (strategy === 'reuse') {
      // Allow caller to pass either a notebook_hint (explicit ID) or rely on
      // notebook_family-style matching via supporting_notebook_ids.
      let hint = input.notebook_hint;

      if (!hint) {
        await refundBudget(engine, reservationId);
        await logDecision({
          surface, skill: 'nlm-research-dispatch', kind: 'error',
          input: { topic: input.topic },
          outcome: 'failed',
          notes: 'notebook_strategy=reuse requires notebook_hint',
        });
        return { ok: false, reason: 'notebook-missing', detail: 'reuse requires notebook_hint' };
      }

      // Capacity precheck via notebook_list (notebook_describe doesn't expose
      // source_count). If the hint isn't in our list it's either deleted or
      // not owned by us — treat as missing.
      const notebooks = await nlmNotebookList(500);
      const target = notebooks.find(nb => nb.id === hint);
      if (!target) {
        await refundBudget(engine, reservationId);
        await logDecision({
          surface, skill: 'nlm-research-dispatch', kind: 'error',
          input: { topic: input.topic, notebook_hint: hint },
          outcome: 'failed',
          notes: `notebook ${hint} not found in user's notebook list`,
        });
        return { ok: false, reason: 'notebook-missing', detail: `notebook ${hint} not visible` };
      }

      if (target.source_count >= NLM_NOTEBOOK_SOURCE_CAP) {
        await refundBudget(engine, reservationId);
        await logDecision({
          surface, skill: 'nlm-research-dispatch', kind: 'skip',
          input: { topic: input.topic, notebook_hint: hint },
          outcome: 'failed',
          notes: `refused-full: sources=${target.source_count}/${NLM_NOTEBOOK_SOURCE_CAP}`,
        });
        return {
          ok: false,
          reason: 'notebook-full',
          detail: `notebook ${hint} at ${target.source_count}/${NLM_NOTEBOOK_SOURCE_CAP}`,
        };
      }

      notebook_id = hint;
      strategyTaken = 'reuse';
    } else {
      // Pre-dispatch short-circuit: if the caller supplied supporting
      // notebooks AND a synthesis query, ask them first. If any returns a
      // confident answer, hand the minion straight to nlm-synthesize without
      // spending a research_start credit. Refund the dispatch budget in that
      // case (synthesize will reserve its own).
      const synth = input.synthesis_inputs;
      const supporting = synth?.supporting_notebook_ids ?? [];
      const cnQuery = synth?.query;
      if (supporting.length > 0 && cnQuery) {
        const cn = await nlmCrossNotebookQuery(supporting, cnQuery);
        const hits = cn.filter(r => r.answer && r.answer.length > 200);
        if (hits.length > 0) {
          await refundBudget(engine, reservationId);
          // Enqueue synthesize directly. notebook_id points at the first
          // supporting notebook (synthesize will pull the live answers from
          // each via its own fan-out).
          const queue = new MinionQueue(engine);
          const minionData: NlmMinionData = {
            mode: input.mode || 'deep-research',
            job_id: `short-circuit-${Date.now()}`,
            notebook_id: supporting[0],
            topic: input.topic,
            wiki_target: input.wiki_target,
            requester: input.requester,
            kicked_off_at: new Date().toISOString(),
            eta: new Date().toISOString(),
            next_check_at: new Date().toISOString(),
            synthesis_inputs: synth,
            requesting_coach: input.requesting_coach,
          };
          await queue.add('nlm-synthesize', minionData as any, { max_attempts: 3 });
          await logDecision({
            surface, skill: 'nlm-research-dispatch', kind: 'dispatch',
            input: { topic: input.topic, wiki_target: input.wiki_target },
            outcome: 'dispatched',
            latency_ms: Date.now() - start,
            notes: `short-circuit: cross-notebook hits=${hits.length}/${supporting.length}; skipping research_start${input.requesting_coach ? ` coach=${input.requesting_coach}` : ''}`,
          });
          return { ok: true, job_id: minionData.job_id, notebook_id: minionData.notebook_id, eta: minionData.eta };
        }
      }

      // strategy === 'new' — create a fresh notebook for this dispatch
      const title = buildNotebookTitle(input);
      const created = await nlmNotebookCreate(title);
      notebook_id = created.id;
      createdNotebookId = created.id;

      // Seed sources if provided
      for (const src of input.sources ?? []) {
        if (src.kind === 'url') await nlmNotebookAddUrl(notebook_id, src.url);
        else if (src.kind === 'text') await nlmNotebookAddText(notebook_id, src.title, src.body);
        else if (src.kind === 'drive') await nlmNotebookAddDrive(notebook_id, src.drive_id);
      }
    }

    if (!notebook_id) throw new Error('Could not resolve notebook_id');

    // 4. Start Research
    // notebooklm-mcp uses 'fast'/'deep' for mode. Translate from our internal
    // labels.
    const mode: NlmMinionData['mode'] = input.mode || 'deep-research';
    const research = await nlmResearchStart({
      notebook_id,
      query: buildResearchQuery(input),
      mode: mode === 'deep-research' ? 'deep' : 'fast',
    });

    const job_id = research.task_id;
    const eta = research.eta || new Date(Date.now() + 15 * 60 * 1000).toISOString();

    // 5. Commit Budget
    await commitBudget(engine, reservationId, 1);

    // 6. Enqueue poller
    const queue = new MinionQueue(engine);
    const minionData: NlmMinionData = {
      mode,
      job_id,
      notebook_id,
      topic: input.topic,
      wiki_target: input.wiki_target,
      requester: input.requester,
      kicked_off_at: new Date().toISOString(),
      eta,
      next_check_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      synthesis_inputs: input.synthesis_inputs,
      requesting_coach: input.requesting_coach,
    };

    // Initial 3-min wait gives NotebookLM time to start the task. After that
    // we use a tight 60s exponential base (60s, 2m, 4m, 8m, 16m, 32m, ...)
    // which converges quickly when research is nearly done while still
    // backing off to a sane cadence on long runs. The previous 30-min base
    // pushed the second attempt 30 minutes out, which was useless for fast
    // research and frustrating for deep research where the task often
    // finishes in 5-10 min.
    await queue.add('nlm-poll', minionData as any, {
      delay: 3 * 60 * 1000,
      max_attempts: 24,
      backoff_type: 'exponential',
      backoff_delay: 60 * 1000,
    });

    await logDecision({
      surface, skill: 'nlm-research-dispatch', kind: 'dispatch',
      input: {
        topic: input.topic, wiki_target: input.wiki_target,
        requester: input.requester, strategy,
      },
      outcome: 'dispatched',
      latency_ms: Date.now() - start,
      notes: `strategy=${strategyTaken} job_id=${job_id} notebook_id=${notebook_id} eta=${eta}${input.requesting_coach ? ` coach=${input.requesting_coach}` : ''}`,
    });

    return { ok: true, job_id, notebook_id, eta };

  } catch (err) {
    await refundBudget(engine, reservationId);
    const msg = err instanceof Error ? err.message : String(err);

    // Cleanup any notebook we created before the failure to avoid orphans.
    if (createdNotebookId) {
      try {
        await nlmNotebookDelete(createdNotebookId);
      } catch (cleanupErr) {
        const cmsg = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
        await logDecision({
          surface, skill: 'nlm-research-dispatch', kind: 'error',
          input: { topic: input.topic, notebook_id: createdNotebookId },
          outcome: 'failed',
          notes: `cleanup-failed: ${cmsg}`,
        });
      }
    }

    await logDecision({
      surface, skill: 'nlm-research-dispatch', kind: 'error',
      input: { topic: input.topic },
      outcome: 'failed',
      latency_ms: Date.now() - start,
      notes: msg,
    });
    // Throwing (not returning ok:false) lets the worker correctly mark the
    // job as failed instead of completed-with-bad-result.
    throw new Error(`nlm-research-dispatch failed: ${msg}`);
  }
}

function buildNotebookTitle(input: DispatchInput): string {
  const date = new Date().toISOString().slice(0, 10);
  const slug = input.topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `research-${slug}-${date}`;
}

function buildResearchQuery(input: DispatchInput): string {
  if (input.mode === 'report') {
    return `Produce a structured report on: ${input.topic}. Use Markdown with clear section headers and cite sources inline.`;
  }
  return `Deep research on: ${input.topic}. Focus on accuracy, technical depth, and source diversity. Provide citations inline.`;
}
