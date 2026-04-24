import type { BrainEngine } from '../../src/core/engine.ts';
import { MinionQueue } from '../../src/core/minions/queue.ts';
import { nlmHealth } from '../../src/lib/nlm/health.ts';
import { callNlmTool } from '../../src/lib/nlm/mcp-client.ts';
import { reserveBudget, commitBudget, refundBudget } from '../../src/lib/nlm/budget.ts';
import type { NlmMinionData } from '../../src/lib/nlm/types.ts';
import { logDecision } from '../../../lib/decisions.ts';

export async function poll(engine: BrainEngine, data: NlmMinionData): Promise<void> {
  const start = Date.now();

  // 1. Health Check
  const health = await nlmHealth();
  if (!health.ok) {
    await logDecision({
      surface: 'cron',
      skill: 'nlm-poll',
      kind: 'error',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      notes: `auth check failed: ${health.reason}`,
    });
    throw new Error(`NLM Health Check failed: ${health.reason}`);
  }

  // 2. Budget Check (Poll pool)
  const reservationId = await reserveBudget(engine, 'poll', 1);
  if (!reservationId) {
    await logDecision({
      surface: 'cron',
      skill: 'nlm-poll',
      kind: 'skip',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      notes: 'poll budget exhausted',
    });
    throw new Error('NLM Poll budget exhausted');
  }

  try {
    // 3. Check Research Status
    const statusResult = await callNlmTool('research_status', {
      notebook_id: data.notebook_id,
      task_id: data.job_id,
    });

    await commitBudget(engine, reservationId, 1);

    if (statusResult.status === 'completed') {
      const queue = new MinionQueue(engine);
      await queue.add('nlm-report-ingest', {
        ...data,
        completed_at: new Date().toISOString(),
      } as any);
      await logDecision({
        surface: 'cron',
        skill: 'nlm-poll',
        kind: 'dispatch',
        input: { job_id: data.job_id, topic: data.topic },
        outcome: 'dispatched',
        latency_ms: Date.now() - start,
        notes: 'research complete; handed off to nlm-report-ingest',
      });
      return;
    }

    if (statusResult.status === 'failed' || statusResult.status === 'cancelled') {
      await logDecision({
        surface: 'cron',
        skill: 'nlm-poll',
        kind: 'error',
        input: { job_id: data.job_id, topic: data.topic },
        outcome: 'failed',
        latency_ms: Date.now() - start,
        notes: `job ${statusResult.status}: ${statusResult.reason || 'no reason'}`,
      });
      throw new Error(`NotebookLM job ${statusResult.status}: ${statusResult.reason || 'No reason provided'}`);
    }

    // Still pending — throw so minion worker retries via backoff
    await logDecision({
      surface: 'cron',
      skill: 'nlm-poll',
      kind: 'skip',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'skipped',
      latency_ms: Date.now() - start,
      notes: `still ${statusResult.status}; will retry`,
    });
    throw new Error(`NotebookLM job ${data.job_id} still ${statusResult.status}. Retrying via backoff.`);

  } catch (err) {
    await refundBudget(engine, reservationId);
    throw err;
  }
}
