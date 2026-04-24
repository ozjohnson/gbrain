import type { BrainEngine } from '../../src/core/engine.ts';
import { MinionQueue } from '../../src/core/minions/queue.ts';
import { logDecision } from '../../../lib/decisions.ts';

export async function run(engine: BrainEngine): Promise<void> {
  const start = Date.now();
  const queue = new MinionQueue(engine);
  const result = await queue.handleStalled();

  if (result.requeued.length > 0 || result.dead.length > 0) {
    console.log(`[orphan-minion-sweep] ${result.requeued.length} requeued, ${result.dead.length} dead-lettered.`);
  }

  await logDecision({
    surface: 'cron',
    skill: 'orphan-minion-sweep',
    kind: 'merge',
    outcome: 'merged',
    latency_ms: Date.now() - start,
    notes: `requeued=${result.requeued.length} dead=${result.dead.length}`,
  });
}
