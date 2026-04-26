import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export async function withNlmClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const command = process.env.KB_NOTEBOOKLM_MCP_BIN || 'notebooklm-mcp';
  const transport = new StdioClientTransport({
    command,
  });

  const client = new Client(
    { name: 'gbrain-nlm-bridge', version: '1.0.0' },
    { capabilities: {} }
  );

  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await transport.close();
  }
}

/**
 * Per-call timeout in milliseconds. The MCP SDK's default request timeout
 * is 60s, which is fine for fast lookups (notebook_list, notebook_create)
 * but can cause two specific failure modes against the live notebooklm-mcp:
 *   1. research_status sometimes blocks server-side regardless of max_wait=0,
 *      so we cap it tightly and treat timeouts as "still running, retry".
 *   2. notebook_query against large notebooks (300-source astrology corpus)
 *      can run 60-90s, so we extend it.
 */
const PER_TOOL_TIMEOUT_MS: Record<string, number> = {
  research_status: 20_000,
  notebook_query: 180_000,
  cross_notebook_query: 180_000,
  research_import: 60_000,
  report_create: 120_000,
};
const DEFAULT_TOOL_TIMEOUT_MS = 60_000;

export class NlmTimeoutError extends Error {
  constructor(public toolName: string, public timeoutMs: number) {
    super(`NLM tool ${toolName} timed out after ${timeoutMs}ms`);
    this.name = 'NlmTimeoutError';
  }
}

export async function callNlmTool(toolName: string, args: any, opts?: { timeoutMs?: number }): Promise<any> {
  if (process.env.NLM_DRY_RUN === '1') {
    console.log(`[NLM DRY RUN] Calling ${toolName} with:`, JSON.stringify(args));
    // Return mock data based on tool
    const uid = () => Math.random().toString(36).slice(2, 10);
    const mockBody = (label: string) =>
      `[dry-run:${label}] Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam.`;
    // Mocks mirror the real notebooklm-mcp envelope: every response is
    // { status: "success", <payload> } and create-style tools nest under
    // a tool-specific key (e.g. notebook_create → { notebook: { id, ... } }).
    const ok = (extra: Record<string, unknown>) => ({ status: 'success', ...extra });
    if (toolName === 'notebook_list') return ok({ count: 0, notebooks: [] });
    if (toolName === 'notebook_create') {
      const id = `mock-nb-${uid()}`;
      return ok({ notebook: { id, title: args.title, url: `mock://nb/${id}` } });
    }
    if (toolName === 'notebook_delete') return ok({ message: `mock delete ${args.notebook_id}` });
    if (toolName === 'research_start') {
      return ok({ research: {
        task_id: `mock-task-${uid()}`,
        notebook_id: args.notebook_id ?? `mock-nb-${uid()}`,
        eta: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      }});
    }
    if (toolName === 'research_status') {
      return ok({ research: { status: 'completed', task_id: args.task_id, polls_made: 1 }});
    }
    if (toolName === 'research_import') return ok({ imported: true });
    if (toolName === 'notebook_describe') return ok({ summary: '', suggested_topics: [] });
    if (toolName === 'notebook_get') return ok({ notebook: { id: args.notebook_id, title: 'mock', source_count: 0 }});
    if (toolName === 'notebook_add_text') return ok({ source_id: `mock-src-${uid()}` });
    if (toolName === 'notebook_add_url') return ok({ source_id: `mock-src-${uid()}` });
    if (toolName === 'notebook_add_drive') return ok({ source_id: `mock-src-${uid()}` });
    if (toolName === 'notebook_query') return ok({ answer: mockBody('notebook_query'), sources: [] });
    if (toolName === 'report_create') return ok({ report: { report_id: `mock-report-${uid()}`, content: mockBody('report_create'), status: 'completed' }});
    if (toolName === 'source_get_content') return ok({ content: mockBody('source_get_content'), source_id: args.source_id });
    return ok({});
  }

  const timeoutMs = opts?.timeoutMs ?? PER_TOOL_TIMEOUT_MS[toolName] ?? DEFAULT_TOOL_TIMEOUT_MS;

  return await withNlmClient(async (client) => {
    // Race the tool call against a wall-clock timeout. The MCP SDK's own
    // request timeout (-32001) tends to be inconsistent across versions and
    // doesn't cover server-side hangs that ignore param-level limits; the
    // wall-clock race is robust to both.
    const result = await Promise.race([
      client.callTool({ name: toolName, arguments: args }, undefined, { timeout: timeoutMs }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new NlmTimeoutError(toolName, timeoutMs)), timeoutMs)
      ),
    ]);

    const content = (result.content ?? []) as Array<{ text?: string }>;
    if (result.isError) {
      const msg = content.map((c) => c.text ?? '').join('\n');
      throw new Error(`NLM Tool Error (${toolName}): ${msg}`);
    }

    // Parse JSON from content if possible
    const text = content[0]?.text;
    if (text) {
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    }
    return result;
  });
}
