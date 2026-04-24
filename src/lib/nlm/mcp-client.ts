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

export async function callNlmTool(toolName: string, args: any): Promise<any> {
  if (process.env.NLM_DRY_RUN === '1') {
    console.log(`[NLM DRY RUN] Calling ${toolName} with:`, JSON.stringify(args));
    // Return mock data based on tool
    if (toolName === 'notebook_list') return { notebooks: [] };
    if (toolName === 'notebook_create') return { notebook_id: 'mock-nb-id', title: args.title };
    if (toolName === 'research_start') return { task_id: 'mock-task-id', eta: new Date(Date.now() + 15 * 60 * 1000).toISOString() };
    if (toolName === 'research_status') return { status: 'completed', task_id: args.task_id };
    if (toolName === 'research_import') return { imported: true };
    return {};
  }

  return await withNlmClient(async (client) => {
    const result = await client.callTool({
      name: toolName,
      arguments: args,
    });
    
    if (result.isError) {
      const msg = result.content.map((c: any) => c.text).join('\n');
      throw new Error(`NLM Tool Error (${toolName}): ${msg}`);
    }
    
    // Parse JSON from content if possible
    const text = result.content[0]?.text;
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
