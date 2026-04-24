import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import matter from 'gray-matter';
import type { BrainEngine } from '../core/engine.ts';
import { MinionQueue } from '../core/minions/queue.ts';
import { lock, unlock } from '../../../lib/tick/lock.ts';
import { logDecision } from '../../../lib/decisions.ts';

/**
 * cron-tick command
 * 
 * Invoked by the external tick script.
 * 1. Resolves the skills mapped to a lane in brain/.gbrain/cron.yml
 * 2. Acquires a lane lock (file-based) to prevent concurrent overlaps.
 * 3. Submits each skill as a minion job.
 * 4. Releases the lock.
 */
export async function runCronTick(engine: BrainEngine, args: string[]) {
  let lane: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--lane' && i + 1 < args.length) {
      lane = args[i + 1];
    } else if (args[i].startsWith('--lane=')) {
      lane = args[i].split('=')[1];
    }
  }

  if (!lane) {
    console.error('Usage: gbrain cron-tick --lane <name>');
    process.exit(1);
  }

  const brainRoot = process.env.GBRAIN_BRAIN_DIR || join(process.cwd(), '../brain');
  const cronPath = join(brainRoot, '.gbrain/cron.yml');

  if (!existsSync(cronPath)) {
    console.error(`[cron-tick] Error: Config not found at ${cronPath}`);
    process.exit(1);
  }

  let config: any;
  try {
    const raw = readFileSync(cronPath, 'utf8');
    // Use gray-matter to parse the YAML content
    config = matter(`---\n${raw}\n---`).data;
  } catch (e) {
    console.error(`[cron-tick] Failed to parse cron.yml: ${e}`);
    process.exit(1);
  }

  const laneConfig = config.lanes?.[lane];
  if (!laneConfig) {
    console.error(`[cron-tick] Error: Lane "${lane}" not defined in cron.yml`);
    process.exit(1);
  }

  const skills = laneConfig.skills || [];
  if (skills.length === 0) {
    console.log(`[cron-tick] Lane "${lane}" has no skills. Skipping.`);
    return;
  }

  // Lane Locking: prevents Task Scheduler overlaps if a previous run is still hanging
  const hasLock = await lock(lane);
  if (!hasLock) {
    console.warn(`[cron-tick] Lane "${lane}" is already locked. Overlap detected, skipping this tick.`);
    return;
  }

  try {
    const queue = new MinionQueue(engine);
    for (const skill of skills) {
      console.log(`[cron-tick] Dispatching skill: ${skill}`);
      await queue.add(skill, {
        lane,
        triggered_at: new Date().toISOString()
      }, {
        // Daily idempotency to prevent multiple dispatches of the same skill per lane per day
        // even if the lock somehow failed or was manually cleared.
        idempotency_key: `cron-${lane}-${skill}-${new Date().toISOString().split('T')[0]}`
      });
      await logDecision({
        surface: 'cron',
        skill: 'cron-tick',
        kind: 'dispatch',
        input: { lane, target_skill: skill },
        outcome: 'dispatched',
        notes: `dispatched ${skill} for lane ${lane}`,
      });
    }
    console.log(`[cron-tick] Successfully dispatched ${skills.length} skills for lane "${lane}".`);
  } catch (e) {
    console.error(`[cron-tick] Critical failure during dispatch: ${e}`);
    throw e;
  } finally {
    await unlock(lane);
  }
}
