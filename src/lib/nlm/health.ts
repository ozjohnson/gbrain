import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import type { NlmHealth } from './types.ts';

export async function nlmHealth(): Promise<NlmHealth> {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const authPath = join(home, '.notebooklm-mcp', 'auth.json');

  if (!existsSync(authPath)) {
    return { ok: false, reason: 'auth-missing', detail: `File not found: ${authPath}` } as any;
  }

  try {
    const auth = JSON.parse(readFileSync(authPath, 'utf-8'));
    // auth.json typically contains a cookies array or a raw cookie string.
    // The jacob-bd/notebooklm-mcp server usually stores them in a format 
    // that includes expiry. If we can't find expiry, we assume OK for now
    // and let the first MCP call fail if needed.
    
    // Check for obvious expiry if present (depends on MCP server version)
    // Most MCP servers don't expose expiry in a standard way yet.
    // For now, presence of the file and non-empty content is our proxy.
    if (!auth.cookies && !auth.cookie) {
      return { ok: false, reason: 'auth-malformed', detail: 'No cookies found in auth.json' } as any;
    }

    return { ok: true };
  } catch (e: any) {
    return { ok: false, reason: 'auth-error', detail: e.message } as any;
  }
}
