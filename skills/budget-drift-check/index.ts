import { snapshot } from '../../../lib/tick/budget.ts';
import { logDecision } from '../../../lib/decisions.ts';

export async function run(): Promise<void> {
  const start = Date.now();
  const pools = await snapshot();
  const summary = pools.map(p => `${p.name}: ${p.remaining}/${p.cap}`).join(', ');
  console.log(`[budget-drift-check] ${summary}`);
  await logDecision({
    surface: 'cron',
    skill: 'budget-drift-check',
    kind: 'lookup',
    outcome: 'hit-fresh',
    latency_ms: Date.now() - start,
    notes: summary,
  });
}
