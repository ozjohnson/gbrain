import type { PageType } from '../../core/types.ts';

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
}

export type DispatchInput = {
  topic: string;
  notebook_hint?: string;
  sources?: Array<
    | { kind: 'url'; url: string }
    | { kind: 'text'; title: string; body: string }
    | { kind: 'drive'; drive_id: string }
  >;
  mode?: 'deep-research' | 'report';
  requester: 'user' | 'scheduler';
  wiki_target?: string;
};

export type DispatchResult = 
  | { ok: true; job_id: string; eta: string }
  | { ok: false; reason: 'auth' | 'budget-exhausted' | 'nlm-error'; detail?: string };

export interface NlmHealth {
  ok: boolean;
  expiresIn?: number; // seconds
  reason?: string;
}
