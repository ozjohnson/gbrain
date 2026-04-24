import type { BrainEngine } from '../../src/core/engine.ts';
import { nlmHealth } from '../../src/lib/nlm/health.ts';
import { callNlmTool } from '../../src/lib/nlm/mcp-client.ts';
import { reserveBudget, commitBudget, refundBudget } from '../../src/lib/nlm/budget.ts';
import type { NlmMinionData } from '../../src/lib/nlm/types.ts';
import { logDecision } from '../../../lib/decisions.ts';

export async function ingest(engine: BrainEngine, data: NlmMinionData): Promise<void> {
  const start = Date.now();

  // 1. Health Check
  const health = await nlmHealth();
  if (!health.ok) {
    await logDecision({
      surface: 'cron',
      skill: 'nlm-report-ingest',
      kind: 'error',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      notes: `auth check failed: ${health.reason}`,
    });
    throw new Error(`NLM Health Check failed: ${health.reason}`);
  }

  // 2. Budget Check
  const reservationId = await reserveBudget(engine, 'reserve', 1);
  if (!reservationId) {
    await logDecision({
      surface: 'cron',
      skill: 'nlm-report-ingest',
      kind: 'skip',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      notes: 'ingest budget exhausted',
    });
    throw new Error('NLM Ingest budget exhausted');
  }

  try {
    // 3. Import Research
    await callNlmTool('research_import', {
      notebook_id: data.notebook_id,
      task_id: data.job_id,
    });

    // 4. Get Report Content
    const report = await callNlmTool('notebook_query', {
      notebook_id: data.notebook_id,
      query: `Generate a comprehensive technical report on ${data.topic} based on the imported research.
      Use Markdown format. Include a "Sources" section at the end with citations.`,
    });

    await commitBudget(engine, reservationId, 1);

    // 5. Call wiki-merge (Invariant 2: writes go through GBrain skills)
    const { merge } = await import('../wiki-merge/index.ts');
    await merge(engine, {
      topic: data.topic,
      content: report.answer || report,
      wiki_target: data.wiki_target,
      sources: data.notebook_id,
      metadata: {
        last_refreshed: new Date().toISOString(),
        volatility: 'high',
        refresh_cadence: '1 month',
      }
    });

    await logDecision({
      surface: 'cron',
      skill: 'nlm-report-ingest',
      kind: 'merge',
      input: { job_id: data.job_id, topic: data.topic, wiki_target: data.wiki_target },
      outcome: 'merged',
      latency_ms: Date.now() - start,
      notes: `merged report for ${data.topic} into ${data.wiki_target}`,
    });

  } catch (err) {
    await refundBudget(engine, reservationId);
    const msg = err instanceof Error ? err.message : String(err);
    await logDecision({
      surface: 'cron',
      skill: 'nlm-report-ingest',
      kind: 'error',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      latency_ms: Date.now() - start,
      notes: msg,
    });
    throw err;
  }
}
