import { callNlmTool } from './mcp-client.ts';

// The notebooklm-mcp server wraps every response in an envelope:
//   { status: "success" | "error", message?: string, ...toolPayload }
// and frequently nests the payload under a tool-specific key.
// Each exported function unwraps the envelope and normalizes the payload
// into a stable, documented shape. Callers should never need to read
// `status`, `message`, or tool-specific nesting directly.

function unwrap<T>(toolName: string, raw: any): T {
  if (raw == null) throw new Error(`${toolName}: empty response`);
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { throw new Error(`${toolName}: non-JSON string response`); }
  }
  if (raw.status && raw.status !== 'success') {
    const detail = raw.message || raw.error || JSON.stringify(raw);
    throw new Error(`${toolName}: ${detail}`);
  }
  return raw as T;
}

// ---------- notebook_list ----------

export interface NlmNotebookSummary {
  id: string;
  title: string;
  source_count: number;
  url?: string;
  ownership?: string;
  is_shared?: boolean;
  created_at?: string;
  modified_at?: string;
}

export async function nlmNotebookList(max_results = 100): Promise<NlmNotebookSummary[]> {
  const raw = unwrap<any>('notebook_list', await callNlmTool('notebook_list', { max_results }));
  return Array.isArray(raw.notebooks) ? raw.notebooks : [];
}

// ---------- notebook_create ----------

export interface NlmNotebookCreated {
  id: string;
  title: string;
  url?: string;
}

export async function nlmNotebookCreate(title: string): Promise<NlmNotebookCreated> {
  const raw = unwrap<any>('notebook_create', await callNlmTool('notebook_create', { title }));
  // Real shape: { status, notebook: { id, title, url } }
  // Tolerate legacy flats: { status, id, ... } or { status, notebook_id, ... }
  const nb = raw.notebook ?? raw;
  const id = nb.id ?? nb.notebook_id;
  if (!id) throw new Error(`notebook_create: no id in ${JSON.stringify(raw)}`);
  return { id, title: nb.title ?? title, url: nb.url };
}

// ---------- notebook_delete ----------

export async function nlmNotebookDelete(notebook_id: string): Promise<void> {
  unwrap('notebook_delete', await callNlmTool('notebook_delete', { notebook_id, confirm: true }));
}

// ---------- notebook_add_* ----------

export async function nlmNotebookAddText(notebook_id: string, title: string, text: string): Promise<void> {
  // The notebooklm-mcp parameter is `text`, not `content` — docs in older
  // skill READMEs got this wrong. The adapter is the single source of truth.
  unwrap('notebook_add_text', await callNlmTool('notebook_add_text', { notebook_id, title, text }));
}

export async function nlmNotebookAddUrl(notebook_id: string, url: string): Promise<void> {
  unwrap('notebook_add_url', await callNlmTool('notebook_add_url', { notebook_id, url }));
}

export async function nlmNotebookAddDrive(notebook_id: string, drive_id: string): Promise<void> {
  unwrap('notebook_add_drive', await callNlmTool('notebook_add_drive', { notebook_id, drive_id }));
}

// ---------- notebook_query ----------

export interface NlmNotebookQueryResult {
  answer: string;
  sources?: any[];
  conversation_id?: string;
}

export async function nlmNotebookQuery(notebook_id: string, query: string, opts?: { source_ids?: string[]; conversation_id?: string; timeout?: number; wallClockTimeoutMs?: number }): Promise<NlmNotebookQueryResult> {
  const raw = unwrap<any>('notebook_query', await callNlmTool('notebook_query', {
    notebook_id,
    query,
    source_ids: opts?.source_ids ?? null,
    conversation_id: opts?.conversation_id ?? null,
    timeout: opts?.timeout ?? null,
  }, opts?.wallClockTimeoutMs ? { timeoutMs: opts.wallClockTimeoutMs } : undefined));
  // Server may return { status, answer, sources } OR { status, response: {...} } OR { status, result: "..." }
  const body = raw.response ?? raw.result ?? raw;
  const answer = typeof body === 'string'
    ? body
    : body.answer ?? body.text ?? body.content ?? '';
  return { answer, sources: body.sources, conversation_id: body.conversation_id };
}

// ---------- research_start ----------

export interface NlmResearchStarted {
  task_id: string;
  notebook_id: string;
  eta?: string;
}

export async function nlmResearchStart(opts: {
  query: string;
  mode: 'fast' | 'deep';
  source?: 'web' | 'drive';
  notebook_id?: string;
  title?: string;
}): Promise<NlmResearchStarted> {
  const raw = unwrap<any>('research_start', await callNlmTool('research_start', {
    query: opts.query,
    mode: opts.mode,
    source: opts.source ?? 'web',
    notebook_id: opts.notebook_id ?? null,
    title: opts.title ?? null,
  }));
  const body = raw.research ?? raw;
  const task_id = body.task_id ?? body.id;
  const notebook_id = body.notebook_id ?? opts.notebook_id;
  if (!task_id) throw new Error(`research_start: no task_id in ${JSON.stringify(raw)}`);
  if (!notebook_id) throw new Error(`research_start: no notebook_id in ${JSON.stringify(raw)}`);
  return { task_id, notebook_id, eta: body.eta };
}

// ---------- research_status ----------

export type NlmResearchState = 'running' | 'completed' | 'failed' | 'cancelled' | 'no_research' | 'pending' | 'unknown';

export interface NlmResearchStatus {
  state: NlmResearchState;
  message?: string;
  report?: string;
  sources?: any[];
  raw: any;
}

/**
 * Fetch research status for a notebook.
 *
 * IMPORTANT: we deliberately default `task_id` to `null` even when the caller
 * has one. The notebooklm-mcp server stores task_id → task mappings in
 * process memory only, so a task_id captured by `research_start` in one
 * process is unknown to a fresh MCP server invocation later (and the server
 * BLOCKS for the full max_wait window trying to look it up). With
 * `task_id: null` the server returns the latest task on the notebook,
 * including the full synthesized report when state is `completed`. That is
 * what we actually want.
 *
 * Pass `compact: false` to receive the full report body (markdown). Default
 * is compact to keep wire size small for in-progress polls.
 */
export async function nlmResearchStatus(notebook_id: string, task_id?: string | null, opts?: { compact?: boolean }): Promise<NlmResearchStatus> {
  const raw = unwrap<any>('research_status', await callNlmTool('research_status', {
    notebook_id,
    task_id: task_id ?? null,
    max_wait: 0,
    poll_interval: 1,
    compact: opts?.compact ?? true,
  }));
  const body = raw.research ?? raw;
  const stateStr = (body.status ?? body.state ?? 'unknown').toString();
  const state: NlmResearchState = ['running', 'completed', 'failed', 'cancelled', 'no_research', 'pending'].includes(stateStr)
    ? (stateStr as NlmResearchState)
    : 'unknown';
  return { state, message: body.message, report: body.report, sources: body.sources, raw: body };
}

// ---------- research_import ----------

export async function nlmResearchImport(notebook_id: string, task_id: string, source_indices?: number[]): Promise<void> {
  unwrap('research_import', await callNlmTool('research_import', {
    notebook_id,
    task_id,
    source_indices: source_indices ?? null,
  }));
}

// ---------- report_create ----------

export interface NlmReportCreated {
  report_id?: string;
  content: string;
  status?: string;
}

/**
 * report_create is a studio action. The real MCP signature is:
 *   notebook_id, source_ids?, report_format, custom_prompt?, language, confirm
 * The skill was previously passing `instructions` (ignored) without `confirm`
 * (defaults to false → no-op). For synthesis we want a free-form prompt, so
 * report_format must be "Create Your Own" and the prompt goes in custom_prompt.
 *
 * After creation the actual body is typically only retrievable via studio_status
 * (polling). Callers should accept that `content` may be empty on immediate
 * return and fall back to `notebook_query` for the synthesized text.
 */
export async function nlmReportCreate(opts: {
  notebook_id: string;
  custom_prompt: string;
  source_ids?: string[];
  language?: string;
}): Promise<NlmReportCreated> {
  const raw = unwrap<any>('report_create', await callNlmTool('report_create', {
    notebook_id: opts.notebook_id,
    report_format: 'Create Your Own',
    custom_prompt: opts.custom_prompt,
    source_ids: opts.source_ids ?? null,
    language: opts.language ?? 'en',
    confirm: true,
  }));
  const body = raw.report ?? raw;
  return {
    report_id: body.report_id ?? body.id,
    content: body.content ?? body.text ?? '',
    status: body.status,
  };
}

// ---------- fan-out helper: cross_notebook_query ----------

/**
 * The MCP server does not expose `cross_notebook_query`. We implement the
 * fan-out in-process by calling notebook_query against each notebook and
 * collecting successful answers. Failures are reported per-notebook; the
 * batch does not abort on a single failure.
 */
export interface NlmCrossResult {
  notebook_id: string;
  answer?: string;
  error?: string;
}

export async function nlmCrossNotebookQuery(notebook_ids: string[], query: string, opts?: { perNotebookTimeoutMs?: number }): Promise<NlmCrossResult[]> {
  // Default to 90s per notebook for fan-out: short enough that one slow
  // notebook can't stall the whole synthesis pipeline, long enough that
  // average-sized corpora answer comfortably. Caller can override.
  const perNotebookTimeoutMs = opts?.perNotebookTimeoutMs ?? 90_000;
  const out: NlmCrossResult[] = [];
  for (const id of notebook_ids) {
    try {
      const r = await nlmNotebookQuery(id, query, { wallClockTimeoutMs: perNotebookTimeoutMs });
      out.push({ notebook_id: id, answer: r.answer });
    } catch (err) {
      out.push({ notebook_id: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
