import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import matter from 'gray-matter';
import { execSync } from 'child_process';
import type { BrainEngine } from '../../src/core/engine.ts';
import { wikifyContent, enforceMetadata } from '../../src/core/wikifier.ts';

export interface MergeInput {
  topic: string;
  content: string;
  wiki_target?: string; // e.g. "research/quantum-computing.md"
  sources?: string;
  metadata?: {
    volatility?: string;
    refresh_cadence?: string;
    last_refreshed?: string;
    coach?: string;            // NEW
    entry_kind?: string;       // NEW — 'study' for Phase 5; future: 'observation' | 'plan' | etc.
  };
}

/**
 * Invariant 2: The only write path to brain/wiki/.
 * Handles frontmatter injection and conflict resolution.
 */
export async function merge(engine: BrainEngine, input: MergeInput): Promise<void> {
  const wikiRoot = join(process.cwd(), '..', 'brain', 'wiki'); // Assumes gbrain is in E:/Knowledgebase/gbrain
  const targetPath = input.wiki_target || `${input.topic.toLowerCase().replace(/\s+/g, '-')}.md`;
  const fullPath = join(wikiRoot, targetPath);

  mkdirSync(dirname(fullPath), { recursive: true });

  let existingContent = '';
  let existingFrontmatter: Record<string, any> = {};

  if (existsSync(fullPath)) {
    const raw = readFileSync(fullPath, 'utf-8');
    const parsed = matter(raw);
    existingContent = parsed.content;
    existingFrontmatter = parsed.data;
  }

  // Determine if we need LLM-assisted merge
  let finalContent = input.content;
  if (existingContent && existingContent.trim() !== '') {
    // If we have existing content, we merge.
    // If KB_TICK_LANE is set, we MUST shell out to claude -p
    if (process.env.KB_TICK_LANE) {
      const claudeBin = process.env.KB_CLAUDE_BIN || 'claude';
      const prompt = `Merge the following new research into the existing wiki entry for "${input.topic}". 
      Preserve existing human edits. Integrate new technical details. 
      Output ONLY the final merged markdown content.
      
      EXISTING CONTENT:
      ${existingContent}
      
      NEW RESEARCH:
      ${input.content}`;

      const stdout = execSync(`${claudeBin} -p "${prompt.replace(/"/g, '\\"')}"`, { encoding: 'utf-8' });
      finalContent = stdout;
    } else {
      // In interactive mode, or when KB_TICK_LANE is not set, we do not have 
      // a reliable LLM merge tool configured. To prevent data loss, we append 
      // the new research with a clear separator.
      if (existingContent.trim() === input.content.trim()) {
        finalContent = existingContent;
      } else {
        finalContent = `${existingContent}\n\n---\n\n## NEW RESEARCH: ${new Date().toISOString().slice(0, 10)}\n\n${input.content}`;
      }
    }
  }

  // Prepare frontmatter
  const frontmatter = {
    ...existingFrontmatter,
    title: input.topic,
    volatility: input.metadata?.volatility || existingFrontmatter['volatility'] || 'high',
    refresh_cadence: input.metadata?.refresh_cadence || existingFrontmatter['refresh_cadence'] || '1 month',
    last_refreshed: input.metadata?.last_refreshed || new Date().toISOString(),
    sources: input.sources || existingFrontmatter['sources'] || 'notebooklm',
    ...(input.metadata?.coach ? { coach: input.metadata.coach } : {}),
    ...(input.metadata?.entry_kind ? { entry_kind: input.metadata.entry_kind } : {}),
  };

  // v0.20.0: Automated Wiki Maintenance Integration
  // Apply wikification and metadata enforcement before write.
  const finalMetadata = enforceMetadata(finalContent, targetPath, frontmatter);
  const wikifiedContent = await wikifyContent(engine, finalContent);

  const output = matter.stringify(wikifiedContent, finalMetadata);
  writeFileSync(fullPath, output, 'utf-8');
  
  console.log(`[Wiki Merge] Written to ${targetPath}`);
}
