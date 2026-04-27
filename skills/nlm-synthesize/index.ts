import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import type { BrainEngine } from '../../src/core/engine.ts';
import { nlmHealth } from '../../src/lib/nlm/health.ts';
import {
  nlmNotebookCreate,
  nlmNotebookDelete,
  nlmNotebookAddText,
  nlmNotebookQuery,
  nlmCrossNotebookQuery,
} from '../../src/lib/nlm/mcp-tools.ts';
import { reserveBudget, commitBudget, refundBudget } from '../../src/lib/nlm/budget.ts';
import type { NlmMinionData } from '../../src/lib/nlm/types.ts';
import { logDecision } from '../../../lib/decisions.ts';

/**
 * Strip artifacts that NotebookLM tends to leak into synthesized output even
 * when the prompt forbids them: numeric footnote markers like `[1]`, `[2, 3]`,
 * `[10-12]` (which don't resolve to anything in our wiki), and a trailing
 * "Sources" section (the frontmatter is authoritative). Keeps real markdown
 * links `[text](url)` untouched.
 */
function stripArtifacts(body: string): string {
  // Remove [N], [N, M], [N-M] style footnote markers (digits only inside).
  // Leave [text](url) markdown links alone — those have a `(` immediately after `]`.
  let out = body.replace(/ ?\[\d+(?:[\s,–-]+\d+)*\](?!\()/g, '');
  // Collapse "  ." or " ." created by the strip
  out = out.replace(/\s+([.,;:])/g, '$1');
  // Collapse runs of spaces left mid-line by the strip.
  out = out.replace(/[ \t]{2,}/g, ' ');
  // Drop a trailing "Sources" / "### Sources" section if present.
  out = out.replace(/\n#{1,6}\s+Sources\s*\n[\s\S]*$/i, '\n');
  // Trim trailing whitespace runs.
  return out.replace(/\s+$/g, '\n');
}

/**
 * Detect date-stamped wiki targets like `astrology/forecast-2026-04-25.md`.
 * These are point-in-time entries — the scheduler should never try to
 * "refresh" them, so they get ephemeral metadata.
 */
function isDateStampedTarget(wiki_target?: string): boolean {
  if (!wiki_target) return false;
  return /-\d{4}-\d{2}-\d{2}(?:\.md)?$/.test(wiki_target);
}

/**
 * Synthesize a wiki entry from multiple source kinds:
 *   - Wiki pages (e.g. a natal chart entry already in brain/wiki/)
 *   - Existing notebooks (queried via per-notebook notebook_query, fanned out)
 *   - The just-completed research output on `data.notebook_id`
 *
 * NotebookLM chat is single-notebook, so real synthesis happens by staging
 * all ingredients into one ephemeral synthesis notebook and asking it to
 * weave them. The MCP server has no `cross_notebook_query` tool, so we
 * implement the fan-out client-side (see nlmCrossNotebookQuery in mcp-tools).
 *
 * The MCP `report_create` tool is a studio action that takes a long time and
 * its output is only retrievable via studio_status polling. For our use case
 * we instead query the staged synthesis notebook directly via notebook_query
 * — the answer is returned synchronously and is good enough for a wiki entry.
 *
 * Called by nlm-poll when a completed research minion carries
 * `synthesis_inputs`. Falls back to ingesting the raw research report if any
 * step fails, rather than silently dropping the user's request.
 */
export async function synthesize(engine: BrainEngine, data: NlmMinionData): Promise<void> {
  const start = Date.now();
  const synth = data.synthesis_inputs;
  if (!synth) throw new Error('nlm-synthesize called with no synthesis_inputs');

  const health = await nlmHealth();
  if (!health.ok) {
    await logDecision({
      surface: 'cron', skill: 'nlm-synthesize', kind: 'error',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      notes: `auth check failed: ${health.reason}`,
    });
    throw new Error(`NLM Health Check failed: ${health.reason}`);
  }

  let reservationId: string | null = null;
  let synthNotebookId: string | undefined;
  const missing: string[] = [];
  // Track only the notebook IDs that actually contributed text to the
  // synthesis. This is what lands in the wiki entry's `sources:` frontmatter,
  // so a timed-out cross-notebook query must NOT advertise itself as a source.
  const contributingNotebookIds: string[] = [];
  let researchContributed = false;

  try {
    // Reserve budget inside the try block so a budget-exhausted error routes
    // through the same catch/fallback path as runtime failures — otherwise the
    // research report (often 30-50KB of paid content) gets silently dropped.
    reservationId = await reserveBudget(engine, 'user-interactive', 1);
    if (!reservationId) {
      throw new Error('NLM synthesis budget exhausted');
    }

    // 1. Create ephemeral synthesis notebook
    const dateSlug = new Date().toISOString().slice(0, 10);
    const targetSlug = (data.wiki_target ?? data.topic)
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    const synthTitle = `synth-${targetSlug}-${dateSlug}`;
    const created = await nlmNotebookCreate(synthTitle);
    synthNotebookId = created.id;

    // 2. Attach wiki pages as text sources
    const wikiRoot = join(process.cwd(), '..', 'brain', 'wiki');
    for (const relPath of synth.wiki_paths ?? []) {
      // Allow callers to omit the .md extension and the wiki/ prefix.
      const candidates = [
        join(wikiRoot, relPath),
        join(wikiRoot, `${relPath}.md`),
        join(wikiRoot, relPath.replace(/^wiki\//, '')),
        join(wikiRoot, `${relPath.replace(/^wiki\//, '')}.md`),
      ];
      const fullPath = candidates.find(p => existsSync(p));
      if (!fullPath) {
        missing.push(`wiki:${relPath}`);
        continue;
      }
      const body = readFileSync(fullPath, 'utf-8');
      await nlmNotebookAddText(synthNotebookId, `wiki:${relPath}`, body);
    }

    // 3. Fan out queries over supporting notebooks, attach each answer
    const supporting = synth.supporting_notebook_ids ?? [];
    const cnQuery = synth.query ?? data.topic;
    if (supporting.length > 0) {
      const cn = await nlmCrossNotebookQuery(supporting, cnQuery);
      for (const r of cn) {
        if (r.error || !r.answer) {
          missing.push(`notebook:${r.notebook_id}${r.error ? `(${r.error})` : ''}`);
          continue;
        }
        await nlmNotebookAddText(synthNotebookId, `notebook:${r.notebook_id}`, r.answer);
        contributingNotebookIds.push(r.notebook_id);
      }
    }

    // 4. Attach the fresh research output. nlm-poll captures the synthesized
    //    report from research_status and passes it through as
    //    `data.research_report` — this avoids querying an empty research
    //    notebook (the MCP doesn't reliably import discovered sources, so
    //    notebook_query against the research notebook returns nothing).
    //    Short-circuit dispatches don't have a research report.
    if (!data.job_id.startsWith('short-circuit-')) {
      if (data.research_report && data.research_report.length > 50) {
        await nlmNotebookAddText(synthNotebookId, `research:${data.job_id}`, data.research_report);
        researchContributed = true;
      } else {
        missing.push(`research:${data.job_id}(no inline report)`);
      }
    }

    // 5. Ask the staged synthesis notebook to weave the sources together.
    //    Using notebook_query (not report_create) because:
    //      - report_create is async-via-studio and returns a poll handle,
    //        not content, so we'd need a separate studio_status loop.
    //      - notebook_query returns the answer synchronously and respects
    //        the freshly-attached sources.
    const synthesisQuery = [
      `Write a single synthesized answer to: ${cnQuery}.`,
      `Weave together all attached sources (titled wiki:*, notebook:*, research:*).`,
      `For every claim, name which source it came from in parentheses (e.g. "(wiki:natal-chart)").`,
      `Use Markdown with clear section headers.`,
      `Do NOT include numeric footnote markers like [1], [2, 3], or [10-12] from the underlying sources — strip them. Use ONLY the parenthetical (wiki:…)/(notebook:…)/(research:…) citation format.`,
      `Do NOT append a "Sources" section — the wiki frontmatter is the authoritative source list.`,
    ].join(' ');
    let synthResult = await nlmNotebookQuery(synthNotebookId, synthesisQuery);
    let synthesisBody = synthResult.answer;
    if (!synthesisBody || synthesisBody.length < 50) {
      throw new Error(`synthesis notebook_query returned empty/too-short answer (len=${synthesisBody?.length ?? 0})`);
    }
    // Belt-and-braces post-processing: even with the explicit instruction,
    // notebook_query sometimes leaks footnote markers and a trailing Sources
    // section. Strip them deterministically before merge so the wiki entry
    // is clean regardless of how literally the model followed instructions.
    synthesisBody = stripArtifacts(synthesisBody);

    // Surface degraded synthesis to the user. If any ingredient was dropped
    // (timeout, missing wiki path, etc), the wiki entry must say so — silent
    // degradation is a trust bug.
    if (missing.length > 0) {
      const banner = `> ⚠ **Partial synthesis.** The following inputs were dropped and are NOT reflected below: ${missing.join(', ')}.\n\n`;
      synthesisBody = banner + synthesisBody;
    }

    await commitBudget(engine, reservationId!, 1);

    // 6. Merge to wiki (the only write path to brain/wiki/)
    const baseMetadata = isDateStampedTarget(data.wiki_target)
      ? {
          last_refreshed: new Date().toISOString(),
          volatility: 'ephemeral',
          refresh_cadence: 'never',
        }
      : {
          last_refreshed: new Date().toISOString(),
          volatility: 'high',
          refresh_cadence: '1 month',
        };
    const metadata = missing.length > 0
      ? { ...baseMetadata, synthesis_missing: missing }
      : baseMetadata;

    const { merge } = await import('../wiki-merge/index.ts');
    await merge(engine, {
      topic: data.topic,
      content: synthesisBody,
      wiki_target: data.wiki_target,
      sources: [
        researchContributed ? data.notebook_id : null,
        synthNotebookId,
        ...contributingNotebookIds,
      ].filter(Boolean).join(','),
      metadata,
    });

    // 7. Tear down the ephemeral synthesis notebook to keep account clean.
    try { await nlmNotebookDelete(synthNotebookId); } catch { /* non-fatal */ }

    await logDecision({
      surface: 'cron', skill: 'nlm-synthesize', kind: 'merge',
      input: {
        job_id: data.job_id, topic: data.topic,
        wiki_target: data.wiki_target,
        synth_notebook_id: synthNotebookId,
      },
      outcome: 'merged',
      latency_ms: Date.now() - start,
      notes: missing.length > 0
        ? `synthesized with missing ingredients: ${missing.join(', ')}`
        : `synthesized from wiki=${synth.wiki_paths?.length ?? 0} notebooks=${supporting.length} research=${data.job_id.startsWith('short-circuit-') ? 0 : 1}`,
    });
  } catch (err) {
    if (reservationId) {
      await refundBudget(engine, reservationId);
    }
    const msg = err instanceof Error ? err.message : String(err);

    // Best-effort cleanup of the ephemeral notebook so failed syntheses don't
    // leak.
    if (synthNotebookId) {
      try { await nlmNotebookDelete(synthNotebookId); } catch { /* non-fatal */ }
    }

    // Fallback: ingest the raw research report so the user's request isn't
    // silently dropped. Re-raise only if the fallback also fails. Skipped for
    // short-circuit dispatches (no research notebook to ingest).
    if (!data.job_id.startsWith('short-circuit-')) {
      try {
        const { ingest } = await import('../nlm-report-ingest/index.ts');
        await ingest(engine, { ...data, synthesis_inputs: undefined });
        await logDecision({
          surface: 'cron', skill: 'nlm-synthesize', kind: 'error',
          input: { job_id: data.job_id, topic: data.topic },
          outcome: 'failed',
          latency_ms: Date.now() - start,
          notes: `synthesis failed (${msg}); fell back to raw ingest`,
        });
        return;
      } catch (fallbackErr) {
        await logDecision({
          surface: 'cron', skill: 'nlm-synthesize', kind: 'error',
          input: { job_id: data.job_id, topic: data.topic },
          outcome: 'failed',
          latency_ms: Date.now() - start,
          notes: `synthesis failed (${msg}); fallback ingest also failed`,
        });
        throw err;
      }
    }

    await logDecision({
      surface: 'cron', skill: 'nlm-synthesize', kind: 'error',
      input: { job_id: data.job_id, topic: data.topic },
      outcome: 'failed',
      latency_ms: Date.now() - start,
      notes: `synthesis failed (${msg}); no research notebook to fall back to`,
    });
    throw err;
  }
}
