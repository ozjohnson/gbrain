import { readdir, rename, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { logDecision } from '../../../lib/decisions.ts';

export async function run(): Promise<void> {
  const start = Date.now();
  const brainDir = process.env.GBRAIN_BRAIN_DIR || join(process.cwd(), '../brain');
  const logDir = join(brainDir, '../logs');
  const archiveDir = join(logDir, 'archive');

  let files: string[] = [];
  try {
    files = await readdir(logDir);
  } catch {
    await logDecision({
      surface: 'cron',
      skill: 'log-rotate',
      kind: 'skip',
      outcome: 'skipped',
      notes: 'logs dir not found',
    });
    return;
  }

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  let archived = 0;

  for (const file of files) {
    if (!file.endsWith('.jsonl') && !file.endsWith('.log')) continue;
    const path = join(logDir, file);
    try {
      const s = await stat(path);
      if (s.mtime < thirtyDaysAgo) {
        await mkdir(archiveDir, { recursive: true });
        const monthStr = s.mtime.toISOString().slice(0, 7);
        const targetDir = join(archiveDir, monthStr);
        await mkdir(targetDir, { recursive: true });
        await rename(path, join(targetDir, file));
        console.log(`[log-rotate] Archived ${file} to archive/${monthStr}/`);
        archived++;
      }
    } catch (e) {
      console.warn(`[log-rotate] Failed to process ${file}:`, e);
    }
  }

  await logDecision({
    surface: 'cron',
    skill: 'log-rotate',
    kind: 'merge',
    outcome: 'merged',
    latency_ms: Date.now() - start,
    notes: `archived ${archived} file(s)`,
  });
}
