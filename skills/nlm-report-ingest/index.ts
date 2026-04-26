import type { BrainEngine } from '../../src/core/engine.ts';
import { reserveBudget, commitBudget, refundBudget } from '../../src/lib/nlm/budget.ts';
import type { NlmMinionData } from '../../src/lib/nlm/types.ts';
import { logDecision } from '../../../lib/decisions.ts';

/**
 * Merge a completed NotebookLM research report into the wiki.
 *
 * The report body is provided inline by nlm-poll via `data.research_report`
 * (captured from research_status). Earlier versions of this skill called
 * research_import + notebook_query, but both of those rely on the
 * notebooklm-mcp server remembering task_ids across processes — which it
 * doesn't — and on the notebook actually containing imported sources, which
 * doesn't reliably happen for deep-research notebooks. The current shape is
 * simpler and works.
 */
export async function ingest(engine: BrainEngine, data: NlmMinionData): Promise<void> {
  const start = Date.now();

  if (!data.research_report || data.research_report.length < 50) {
    await logDecision({
      surface: 'cron', skill: 'nlm-report-ingest', kind: 'error',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      notes: `missing research_report (len=${data.research_report?.length ?? 0})`,
    });
    throw new Error('nlm-report-ingest called without a research_report; nlm-poll should populate it');
  }

  // Use the reserve pool — this is the merge moment.
  const reservationId = await reserveBudget(engine, 'reserve', 1);
  if (!reservationId) {
    await logDecision({
      surface: 'cron', skill: 'nlm-report-ingest', kind: 'skip',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      notes: 'ingest budget exhausted',
    });
    throw new Error('NLM Ingest budget exhausted');
  }

  try {
    await commitBudget(engine, reservationId, 1);

    // Date-stamped wiki targets (e.g. astrology/forecast-2026-04-25.md) are
    // point-in-time entries; the scheduler should never try to refresh them.
    const ephemeral = !!data.wiki_target && /-\d{4}-\d{2}-\d{2}(?:\.md)?$/.test(data.wiki_target);
    const { merge } = await import('../wiki-merge/index.ts');
    await merge(engine, {
      topic: data.topic,
      content: data.research_report,
      wiki_target: data.wiki_target,
      sources: data.notebook_id,
      metadata: ephemeral
        ? {
            last_refreshed: new Date().toISOString(),
            volatility: 'ephemeral',
            refresh_cadence: 'never',
          }
        : {
            last_refreshed: new Date().toISOString(),
            volatility: 'high',
            refresh_cadence: '1 month',
          },
    });

    await logDecision({
      surface: 'cron', skill: 'nlm-report-ingest', kind: 'merge',
      input: { job_id: data.job_id, topic: data.topic, wiki_target: data.wiki_target },
      outcome: 'merged',
      latency_ms: Date.now() - start,
      notes: `merged report (${data.research_report.length} chars) for ${data.topic} into ${data.wiki_target}`,
    });

  } catch (err) {
    await refundBudget(engine, reservationId);
    const msg = err instanceof Error ? err.message : String(err);
    await logDecision({
      surface: 'cron', skill: 'nlm-report-ingest', kind: 'error',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      latency_ms: Date.now() - start,
      notes: msg,
    });
    throw err;
  }
}
