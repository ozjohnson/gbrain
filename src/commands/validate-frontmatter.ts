import { readFileSync, existsSync, readdirSync, lstatSync } from 'fs';
import { join, relative } from 'path';
import { findRepoRoot } from '../core/repo-root.ts';

interface ValidationResult {
  file: string;
  type: 'skill' | 'wiki';
  missing: string[];
  status: 'ok' | 'warn' | 'error';
}

export async function runValidateFrontmatter(args: string[]) {
  const jsonOutput = args.includes('--json');
  const repoRoot = findRepoRoot();
  if (!repoRoot) {
    console.error('Could not find repo root');
    process.exit(1);
  }

  const results: ValidationResult[] = [];

  // 1. Validate Skills
  const skillsDir = join(repoRoot, 'skills');
  if (existsSync(skillsDir)) {
    const entries = readdirSync(skillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const skillPath = join(skillsDir, entry.name, 'SKILL.md');
        if (existsSync(skillPath)) {
          results.push(validateSkillFile(skillPath, repoRoot));
        }
      }
    }
  }

  // 2. Validate Wiki
  // Search for wiki in brain/wiki.
  let brainDir = process.env.BRAIN_DIR;
  if (!brainDir) {
    const candidate1 = join(repoRoot, 'brain');
    const candidate2 = join(repoRoot, '..', 'brain');
    if (existsSync(candidate1)) brainDir = candidate1;
    else if (existsSync(candidate2)) brainDir = candidate2;
    else brainDir = candidate1; // Fallback
  }

  const wikiDir = join(brainDir, 'wiki');
  if (existsSync(wikiDir)) {
    const scanWiki = (dir: string) => {
      const files = readdirSync(dir);
      for (const file of files) {
        const fullPath = join(dir, file);
        if (lstatSync(fullPath).isDirectory()) {
          scanWiki(fullPath);
        } else if (file.endsWith('.md')) {
          results.push(validateWikiFile(fullPath, repoRoot));
        }
      }
    };
    scanWiki(wikiDir);
  }

  if (jsonOutput) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    printResults(results);
  }

  const hasErrors = results.some(r => r.status === 'error');
  process.exit(hasErrors ? 1 : 0);
}

function parseFrontmatter(content: string): Record<string, any> | null {
  // Handle both \n and \r\n, and potential leading BOM or whitespace
  const match = content.trimStart().match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const yaml = match[1];
  const result: Record<string, any> = {};
  
  const lines = yaml.split(/\r?\n/);
  let currentKey: string | null = null;
  
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const keyMatch = trimmed.match(/^([a-z_]+):\s*(.*)/i);
    if (keyMatch) {
      const key = keyMatch[1];
      const val = keyMatch[2].trim();
      if (val) {
        // Simple unquote
        result[key] = val.replace(/^["']|["']$/g, '');
        currentKey = null;
      } else {
        result[key] = []; // assume array if empty key:
        currentKey = key;
      }
    } else if (currentKey && trimmed.startsWith('-')) {
      const val = trimmed.replace(/^-\s*/, '').replace(/^["']|["']$/g, '');
      if (Array.isArray(result[currentKey])) {
        result[currentKey].push(val);
      }
    }
  }
  return result;
}

function validateSkillFile(path: string, root: string): ValidationResult {
  const content = readFileSync(path, 'utf-8');
  const fm = parseFrontmatter(content);
  const relPath = relative(root, path);
  const missing: string[] = [];

  if (!fm) {
    return { file: relPath, type: 'skill', missing: ['frontmatter'], status: 'error' };
  }

  if (!fm.name) missing.push('name');
  if (!fm.version) missing.push('version');
  if (!fm.description) missing.push('description');
  if (!fm.triggers || (Array.isArray(fm.triggers) && fm.triggers.length === 0)) missing.push('triggers');

  return {
    file: relPath,
    type: 'skill',
    missing,
    status: missing.length > 0 ? 'warn' : 'ok'
  };
}

function validateWikiFile(path: string, root: string): ValidationResult {
  const content = readFileSync(path, 'utf-8');
  const fm = parseFrontmatter(content);
  const relPath = relative(root, path);
  const missing: string[] = [];

  if (!fm) {
    // Wiki files might not HAVE frontmatter yet, which is a warning
    return { file: relPath, type: 'wiki', missing: ['frontmatter'], status: 'warn' };
  }

  if (!fm.volatility) missing.push('volatility');
  if (!fm.refresh_cadence) missing.push('refresh_cadence');
  if (!fm.last_refreshed) missing.push('last_refreshed');

  return {
    file: relPath,
    type: 'wiki',
    missing,
    status: missing.length > 0 ? 'warn' : 'ok'
  };
}

function printResults(results: ValidationResult[]) {
  const failing = results.filter(r => r.status !== 'ok');
  if (failing.length === 0) {
    console.log('All files have valid frontmatter.');
    return;
  }

  console.log(`\nFrontmatter Validation Results (${failing.length} issues found):`);
  console.log('===========================================================');
  
  for (const res of failing) {
    const icon = res.status === 'error' ? 'FAIL' : 'WARN';
    console.log(`  [${icon}] ${res.file} (${res.type})`);
    console.log(`    Missing: ${res.missing.join(', ')}`);
  }
  console.log('');
}
