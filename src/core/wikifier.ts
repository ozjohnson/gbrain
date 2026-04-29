import matter from 'gray-matter';
import { BrainEngine } from './engine.ts';
import { stripCodeBlocks } from './link-extraction.ts';

const TAG_MAP: Record<string, string[]> = {
  '#nootropics': ['cognitive', 'brain', 'focus', 'executive function', 'memory', 'neuroprotection', 'nootropic'],
  '#biohacking': ['biohacking', 'optimization', 'supplementation', 'stack', 'nootropic'],
  '#longevity': ['longevity', 'mitochondrial', 'biogenesis', 'resilience', 'aging', 'healthspan'],
  '#astrology': ['natal chart', 'ingress', 'zodiac', 'planet', 'conjunction', 'horoscope', 'astrology'],
  '#productivity': ['automation', 'pipeline', 'efficiency', 'productivity'],
};

/**
 * Enforce wiki metadata rules and apply smart tagging.
 */
export function enforceMetadata(content: string, slug: string, existingData: any = {}): any {
  const today = new Date().toISOString().split('T')[0];
  const data = { ...existingData };
  
  // 1. Title
  if (!data.title) {
    const parts = slug.split('/');
    const last = parts[parts.length - 1];
    data.title = last.split(/[-_]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }
  
  // 2. Aliases
  if (!data.aliases) {
    data.aliases = [];
  }
  
  // 3. Tags
  if (!data.tags || !Array.isArray(data.tags)) {
    data.tags = [];
  }

  // Folder tag (e.g. astrology/forecast -> #astrology)
  const parts = slug.split('/');
  if (parts.length > 1) {
    const folder = parts[0];
    const folderTag = folder.startsWith('#') ? folder : `#${folder}`;
    if (!data.tags.includes(folderTag)) {
      data.tags.push(folderTag);
    }
  }

  // Smart Tagging: Scan title and content for keywords
  const searchScope = `${data.title} ${content}`;
  for (const [tag, keywords] of Object.entries(TAG_MAP)) {
    const regex = new RegExp(`\\b(${keywords.join('|')})\\b`, 'i');
    if (regex.test(searchScope)) {
      if (!data.tags.includes(tag)) {
        data.tags.push(tag);
      }
    }
  }
  
  // 4. Maintenance fields
  if (!data.volatility) data.volatility = 'medium';
  if (!data.refresh_cadence) data.refresh_cadence = '90d';
  if (!data.last_refreshed) data.last_refreshed = today;
  if (!data.sources) data.sources = [];

  return data;
}

/**
 * Automatically inject wikilinks into markdown content based on the brain's link bank.
 */
export async function wikifyContent(engine: BrainEngine, content: string): Promise<string> {
  const pages = await engine.listPages({ limit: 5000 });
  
  // Filter and sort the link bank. 
  // We prefer longer terms to avoid greedy matching of sub-terms.
  const linkBank = pages
    .filter(p => p.title && p.slug && p.title.length > 3)
    .map(p => ({ 
      term: p.title.trim(), 
      slug: p.slug,
      // Priority: wiki pages > others
      priority: p.slug.startsWith('wiki/') ? 1 : 0
    }))
    .sort((a, b) => b.term.length - a.term.length || b.priority - a.priority);

  if (linkBank.length === 0) return content;

  // Protect code blocks and existing wikilinks
  const protectedBlocks: string[] = [];
  let placeholderId = 0;
  
  let processed = content.replace(/(```[\s\S]*?```|`[^`\n]+`|\[\[.*?\]\])/g, (match) => {
    const id = `__PROTECTED_${placeholderId++}__`;
    protectedBlocks.push(match);
    return id;
  });

  // Build a single regex for all terms to avoid nested replacements
  // We escape special characters and join with |
  const terms = linkBank.map(item => item.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const termRegex = new RegExp(`\\b(${terms.join('|')})\\b`, 'gi');

  // Map for fast lookup
  const termToSlug = new Map<string, string>();
  for (const item of linkBank) {
    const lower = item.term.toLowerCase();
    if (!termToSlug.has(lower)) {
      termToSlug.set(lower, item.slug);
    }
  }

  processed = processed.replace(termRegex, (match) => {
    const slug = termToSlug.get(match.toLowerCase());
    if (slug) {
      return `[[${slug}|${match}]]`;
    }
    return match;
  });

  // Restore protected blocks
  placeholderId = 0;
  processed = processed.replace(/__PROTECTED_\d+__/g, () => protectedBlocks[placeholderId++]);

  return processed;
}
