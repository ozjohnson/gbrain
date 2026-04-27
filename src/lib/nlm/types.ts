import type { PageType } from '../../core/types.ts';

export interface SynthesisInputs {
  wiki_paths?: string[];
  supporting_notebook_ids?: string[];
  query?: string;
}

export interface NlmMinionData {
  mode: 'deep-research' | 'report';
  job_id: string;               // NotebookLM side
  notebook_id: string;
  topic: string;
  wiki_target?: string;         // path under brain/wiki/
  requester: 'user' | 'scheduler';
  kicked_off_at: string;        // ISO-8601
  eta: string;                  // ISO-8601 expected completion
  next_check_at: string;        // ISO-8601; scheduler queries by this
  last_error?: string;
  synthesis_inputs?: SynthesisInputs;
  // Populated by nlm-poll when research_status returns the synthesized
  // report. Downstream handlers (ingest/synthesize) consume this directly
  // instead of calling research_import + notebook_query, which is unreliable
  // because the notebooklm-mcp server forgets task_ids across process
  // lifetimes.
  research_report?: string;
  requesting_coach?: string;   // NEW. domain name when a coach dispatches a study.
}

export type DispatchInput = {
  topic: string;
  notebook_strategy?: 'new' | 'reuse';
  notebook_hint?: string;
  sources?: Array<
    | { kind: 'url'; url: string }
    | { kind: 'text'; title: string; body: string }
    | { kind: 'drive'; drive_id: string }
  >;
  mode?: 'deep-research' | 'report';
  requester: 'user' | 'scheduler';
  wiki_target?: string;
  synthesis_inputs?: SynthesisInputs;
  requesting_coach?: string;   // NEW. domain name when a coach dispatches a study.
};

export type DispatchResult =
  | { ok: true; job_id: string; notebook_id: string; eta: string }
  | { ok: false; reason: 'auth' | 'budget-exhausted' | 'nlm-error' | 'notebook-full' | 'notebook-missing'; detail?: string };

export interface NlmHealth {
  ok: boolean;
  expiresIn?: number; // seconds
  reason?: string;
}

export const NLM_NOTEBOOK_SOURCE_CAP = 300;
