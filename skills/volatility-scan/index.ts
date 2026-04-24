import type { BrainEngine } from '../../src/core/engine.ts';
import { snapshot } from '../../../lib/tick/budget.ts';
import { MinionQueue } from '../../src/core/minions/queue.ts';
import { logDecision } from '../../../lib/decisions.ts';

export async function run(engine: BrainEngine): Promise<void> {
  const start = Date.now();
  const pools = await snapshot();
  const scheduledPool = pools.find(p => p.name === 'scheduled-refresh');

  if (!scheduledPool) {
    console.error('[volatility-scan] Pool "scheduled-refresh" not found in budget ledger.');
    await logDecision({
      surface: 'cron',
      skill: 'volatility-scan',
      kind: 'error',
      outcome: 'failed',
      notes: 'pool "scheduled-refresh" missing from budget ledger',
    });
    return;
  }

  if (scheduledPool.remaining <= 0) {
    console.log('[volatility-scan] Budget exhausted. Skipping scan.');
    await logDecision({
      surface: 'cron',
      skill: 'volatility-scan',
      kind: 'skip',
      outcome: 'skipped',
      notes: 'scheduled-refresh budget exhausted',
    });
    return;
  }

  const budget = scheduledPool.remaining;

  const pages = await engine.executeRaw(`
    SELECT slug, title, frontmatter
    FROM pages
    WHERE frontmatter->>'volatility' IS NOT NULL
       OR frontmatter->>'refresh_cadence' IS NOT NULL
  `);

  const staleVictims: any[] = [];
  const now = Date.now();

  for (const page of pages) {
    const fm = (page.frontmatter || {}) as any;
    const volatility = fm.volatility || 'medium';
    const lastRefreshed = fm.last_refreshed ? new Date(fm.last_refreshed).getTime() : 0;

    let cadenceStr = fm.refresh_cadence;
    if (!cadenceStr) {
      if (volatility === 'high') cadenceStr = '7';
      else if (volatility === 'low') cadenceStr = '90';
      else cadenceStr = '30';
    }

    if (cadenceStr === 'never') continue;

    const days = parseInt(cadenceStr.toString().replace('d', ''), 10);
    if (isNaN(days)) continue;

    const cadenceMs = days * 24 * 60 * 60 * 1000;
    if (lastRefreshed + cadenceMs < now) {
      staleVictims.push({
        slug: page.slug,
        title: page.title,
        staleness: now - (lastRefreshed + cadenceMs),
        volatility,
      });
    }
  }

  if (staleVictims.length === 0) {
    console.log('[volatility-scan] No stale pages found.');
    await logDecision({
      surface: 'cron',
      skill: 'volatility-scan',
      kind: 'skip',
      outcome: 'skipped',
      latency_ms: Date.now() - start,
      notes: 'no stale pages',
    });
    return;
  }

  staleVictims.sort((a, b) => b.staleness - a.staleness);

  const queue = new MinionQueue(engine);
  const toDispatch = staleVictims.slice(0, budget);
  let dispatchedCount = 0;

  for (const victim of toDispatch) {
    const existing = await engine.executeRaw(`
      SELECT id FROM minion_jobs
      WHERE name = 'nlm-research-dispatch'
        AND status IN ('waiting', 'active', 'delayed', 'waiting-children')
        AND data->>'topic' = $1
    `, [victim.title]);

    if (existing.length > 0) {
      console.log(`[volatility-scan] Skipping ${victim.slug} (already pending).`);
      continue;
    }

    const stalenessDays = Math.round(victim.staleness / 86400000);
    console.log(`[volatility-scan] Dispatching refresh for: ${victim.slug} (staleness: ${stalenessDays}d)`);

    await queue.add('nlm-research-dispatch', {
      topic: victim.title,
      wiki_target: victim.slug,
      requester: 'scheduler',
    }, {
      idempotency_key: `refresh-${victim.slug}-${new Date().toISOString().split('T')[0]}`,
    });
    dispatchedCount++;
  }

  console.log(`[volatility-scan] Scan complete. Dispatched ${dispatchedCount} research tasks.`);
  await logDecision({
    surface: 'cron',
    skill: 'volatility-scan',
    kind: 'dispatch',
    outcome: dispatchedCount > 0 ? 'dispatched' : 'skipped',
    latency_ms: Date.now() - start,
    notes: `stale=${staleVictims.length} dispatched=${dispatchedCount} budget=${budget}`,
  });
}
