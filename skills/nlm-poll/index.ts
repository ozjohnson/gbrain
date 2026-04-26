import type { BrainEngine } from '../../src/core/engine.ts';
import { MinionQueue } from '../../src/core/minions/queue.ts';
import { nlmHealth } from '../../src/lib/nlm/health.ts';
import { nlmResearchStatus } from '../../src/lib/nlm/mcp-tools.ts';
import { reserveBudget, commitBudget, refundBudget } from '../../src/lib/nlm/budget.ts';
import type { NlmMinionData } from '../../src/lib/nlm/types.ts';
import { logDecision } from '../../../lib/decisions.ts';

/**
 * Polls a research task for completion.
 *
 * Calls research_status with `task_id: null` (see nlmResearchStatus docstring
 * for why). The notebooklm-mcp server returns the latest task on the notebook
 * including the synthesized report when state is `completed`. We capture the
 * report inline and pass it to the next-stage handler so downstream skills
 * never have to call research_import or notebook_query against an empty
 * notebook (both of which fail because the MCP forgets task_ids across
 * sessions and the discovered sources are not yet attached as notebook
 * sources).
 *
 * Throws on transient/non-terminal states so the minion runner re-queues with
 * exponential backoff. Throws on terminal failure (failed/cancelled).
 */
export async function poll(engine: BrainEngine, data: NlmMinionData): Promise<void> {
  const start = Date.now();

  const health = await nlmHealth();
  if (!health.ok) {
    await logDecision({
      surface: 'cron', skill: 'nlm-poll', kind: 'error',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      notes: `auth check failed: ${health.reason}`,
    });
    throw new Error(`NLM Health Check failed: ${health.reason}`);
  }

  const reservationId = await reserveBudget(engine, 'poll', 1);
  if (!reservationId) {
    await logDecision({
      surface: 'cron', skill: 'nlm-poll', kind: 'skip',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      notes: 'poll budget exhausted',
    });
    throw new Error('NLM Poll budget exhausted');
  }

  try {
    // Fetch the *full* status (compact:false) so the report body is included
    // when state is completed. For in-progress polls this is still cheap —
    // the server returns a small JSON saying "running".
    const status = await nlmResearchStatus(data.notebook_id, null, { compact: false });

    await commitBudget(engine, reservationId, 1);

    if (status.state === 'completed') {
      // The server may return state=completed even before a report is
      // assembled. If we don't yet have a substantial body, treat as
      // still-running and retry on backoff.
      if (!status.report || status.report.length < 200) {
        await logDecision({
          surface: 'cron', skill: 'nlm-poll', kind: 'skip',
          input: { job_id: data.job_id, topic: data.topic },
          outcome: 'skipped',
          latency_ms: Date.now() - start,
          notes: `state=completed but report absent/short (${status.report?.length ?? 0}); retrying`,
        });
        throw new Error('research completed but report not yet assembled');
      }

      const queue = new MinionQueue(engine);
      const nextHandler = data.synthesis_inputs ? 'nlm-synthesize' : 'nlm-report-ingest';
      const handoff: NlmMinionData = {
        ...data,
        research_report: status.report,
      };
      await queue.add(nextHandler, {
        ...handoff,
        completed_at: new Date().toISOString(),
      } as any);
      await logDecision({
        surface: 'cron', skill: 'nlm-poll', kind: 'dispatch',
        input: { job_id: data.job_id, topic: data.topic },
        outcome: 'dispatched',
        latency_ms: Date.now() - start,
        notes: `research complete (report ${status.report.length} chars); handed off to ${nextHandler}`,
      });
      return;
    }

    if (status.state === 'failed' || status.state === 'cancelled') {
      await logDecision({
        surface: 'cron', skill: 'nlm-poll', kind: 'error',
        input: { job_id: data.job_id, topic: data.topic },
        outcome: 'failed',
        latency_ms: Date.now() - start,
        notes: `job ${status.state}: ${status.message ?? 'no message'}`,
      });
      throw new Error(`NotebookLM job ${status.state}: ${status.message ?? 'No message'}`);
    }

    // no_research / running / pending / unknown — retry via backoff. Note we
    // treat no_research as transient here (not terminal) because the server
    // sometimes reports it briefly while a freshly-started task is propagating.
    // The dispatch's max_attempts cap prevents an infinite loop on a truly
    // missing task.
    await logDecision({
      surface: 'cron', skill: 'nlm-poll', kind: 'skip',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'skipped',
      latency_ms: Date.now() - start,
      notes: `still ${status.state}; will retry`,
    });
    throw new Error(`NotebookLM job ${data.job_id} still ${status.state}. Retrying via backoff.`);

  } catch (err) {
    await refundBudget(engine, reservationId);
    throw err;
  }
}
