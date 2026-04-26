---
name: nlm-synthesize
version: 1.0.0
description: |
  Weaves a completed research job together with existing wiki entries and existing
  notebooks into a single synthesized wiki entry via an ephemeral synthesis notebook
  + report_create. Invoked by nlm-poll when the completed minion carries
  synthesis_inputs; can also run directly for ad-hoc synthesis.
triggers:
  - "synthesize {topic}"
  - "merge wiki notebook research"
tools:
  - notebook_create
  - notebook_add_text
  - cross_notebook_query
  - notebook_query
  - report_create
mutating: true
---

# nlm-synthesize

## Contract

1. Create a synthesis notebook named `synth-{target-slug}-{date}`.
2. Attach ingredients as text sources:
   - each `wiki_paths` entry (read from `brain/wiki/`).
   - one per supporting notebook (answers fanned out via `cross_notebook_query`).
   - the research output from `data.notebook_id` (via `notebook_query` on that NB).
3. Call `report_create` on the synthesis notebook with an instruction that
   requires per-claim provenance (wiki / notebook / research).
4. Merge the synthesized output to `brain/wiki/{wiki_target}` via `wiki-merge`.

## Failure behavior

- Missing ingredients (wiki path doesn't exist, cross_notebook_query errored
  on a given notebook) are logged in `notes` but do not abort. Synthesis
  runs with whatever it could gather.
- If `report_create` returns empty or the ingredient-collection step throws,
  the skill **falls back to `nlm-report-ingest`** on the original research
  notebook rather than silently dropping the request.
- Only if both synthesis and the fallback fail does the minion throw and
  retry via backoff.

## Budget

- Uses the `reserve` pool (treated as an ingest moment).
- One reservation covering all NLM calls in the synthesis pass.

## Output

Writes:
- `brain/wiki/{wiki_target}` via `wiki-merge`.
- One `logs/decisions.jsonl` entry with `skill: nlm-synthesize`.

The synthesis notebook is retained (tagged `ephemeral-synthesis` via its title
prefix `synth-`) for audit. A separate janitor should sweep these weekly.
