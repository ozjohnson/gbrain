// One-off: ask research_status (no task_id) to find out what the MCP
// server actually sees for our orphan-research notebook, with our 20s
// adapter timeout so we don't hang.
import { callNlmTool, NlmTimeoutError } from '../src/lib/nlm/mcp-client.ts';

const NOTEBOOK_ID = process.argv[2] ?? '750f9029-b056-46bf-9be4-f1ebdd102d58';

async function main() {
  console.log(`probing research_status on ${NOTEBOOK_ID} without task_id...`);
  try {
    const raw = await callNlmTool('research_status', {
      notebook_id: NOTEBOOK_ID,
      task_id: null,
      max_wait: 0,
      poll_interval: 1,
      compact: false,
    });
    console.log('research_status (no task_id):');
    console.log(JSON.stringify(raw, null, 2));
  } catch (err) {
    if (err instanceof NlmTimeoutError) {
      console.error('timed out; the MCP server is hanging on this call');
    } else {
      console.error('error:', err instanceof Error ? err.message : String(err));
    }
  }
}

main();
