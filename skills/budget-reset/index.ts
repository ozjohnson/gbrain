import { reset, snapshot } from '../../../lib/tick/budget.ts';
import { logDecision } from '../../../lib/decisions.ts';

export async function run(): Promise<void> {
  const start = Date.now();
  await reset();
  const pools = await snapshot();
  console.log(`[budget-reset] Reset ${pools.length} pools.`);
  await logDecision({
    surface: 'cron',
    skill: 'budget-reset',
    kind: 'merge',
    outcome: 'merged',
    latency_ms: Date.now() - start,
    notes: pools.map(p => `${p.name}=${p.cap}`).join(', '),
  });
}
