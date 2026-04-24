import type { BrainEngine } from '../../src/core/engine.ts';
import { MinionQueue } from '../../src/core/minions/queue.ts';
import { nlmHealth } from '../../src/lib/nlm/health.ts';
import { callNlmTool } from '../../src/lib/nlm/mcp-client.ts';
import { reserveBudget, commitBudget, refundBudget } from '../../src/lib/nlm/budget.ts';
import type { DispatchInput, DispatchResult, NlmMinionData } from '../../src/lib/nlm/types.ts';
import { logDecision } from '../../../lib/decisions.ts';

/**
 * Dispatches a research task to NotebookLM.
 * 1. Health check (auth)
 * 2. Resolve notebook
 * 3. Reserve budget
 * 4. Start research
 * 5. Enqueue poller
 */
export async function dispatch(engine: BrainEngine, input: DispatchInput): Promise<DispatchResult> {
  const start = Date.now();

  // 1. Health Check
  const health = await nlmHealth();
  if (!health.ok) {
    await logDecision({
      surface: 'cron',
      skill: 'nlm-research-dispatch',
      kind: 'error',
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
      surface: input.requester === 'scheduler' ? 'cron' : 'antigravity',
      skill: 'nlm-research-dispatch',
      kind: 'skip',
      input: { topic: input.topic },
      outcome: 'failed',
      notes: `budget exhausted: pool=${pool}`,
    });
    return { ok: false, reason: 'budget-exhausted', detail: `Pool ${pool} is empty` };
  }

  try {
    // 3. Resolve Notebook
    let notebook_id = input.notebook_hint;
    if (!notebook_id) {
      const list = await callNlmTool('notebook_list', {});
      const existing = (list.notebooks || []).find((nb: any) =>
        nb.title.toLowerCase() === input.topic.toLowerCase()
      );

      if (existing) {
        notebook_id = existing.notebook_id;
      } else {
        const created = await callNlmTool('notebook_create', { title: input.topic });
        notebook_id = created.notebook_id;
      }
    }

    if (!notebook_id) throw new Error('Could not resolve or create notebook');

    // 4. Start Research
    const mode = input.mode || 'report';
    const research = await callNlmTool('research_start', {
      notebook_id,
      query: `Deep research on ${input.topic}. Focus on accuracy and technical depth.`,
    });

    const job_id = research.task_id;
    const eta = research.eta || new Date(Date.now() + 15 * 60 * 1000).toISOString();

    // 5. Commit Budget
    await commitBudget(engine, reservationId, 1);

    // 6. Enqueue Poller (Option B: Individual Minion)
    const queue = new MinionQueue(engine);
    const minionData: NlmMinionData = {
      mode: mode as 'deep-research' | 'report',
      job_id,
      notebook_id,
      topic: input.topic,
      wiki_target: input.wiki_target,
      requester: input.requester,
      kicked_off_at: new Date().toISOString(),
      eta,
      next_check_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    };

    await queue.add('nlm-poll', minionData as any, {
      delay: 5 * 60 * 1000,
      max_attempts: 48,
      backoff_type: 'exponential',
      backoff_delay: 30 * 60 * 1000,
    });

    await logDecision({
      surface: input.requester === 'scheduler' ? 'cron' : 'antigravity',
      skill: 'nlm-research-dispatch',
      kind: 'dispatch',
      input: { topic: input.topic, wiki_target: input.wiki_target, requester: input.requester },
      outcome: 'dispatched',
      latency_ms: Date.now() - start,
      notes: `job_id=${job_id} eta=${eta}`,
    });

    return { ok: true, job_id, eta };

  } catch (err) {
    await refundBudget(engine, reservationId);
    const msg = err instanceof Error ? err.message : String(err);
    await logDecision({
      surface: input.requester === 'scheduler' ? 'cron' : 'antigravity',
      skill: 'nlm-research-dispatch',
      kind: 'error',
      input: { topic: input.topic },
      outcome: 'failed',
      latency_ms: Date.now() - start,
      notes: msg,
    });
    return { ok: false, reason: 'nlm-error', detail: msg };
  }
}
