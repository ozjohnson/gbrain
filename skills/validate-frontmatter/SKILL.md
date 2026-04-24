---
name: validate-frontmatter
version: 1.0.0
description: |
  Ensures all files (skills and wiki pages) have the required frontmatter fields.
  For skills, checks for triggers, tools, version, and name.
  For wiki pages, checks for volatility, refresh_cadence, and last_refreshed.
triggers:
  - "validate frontmatter"
  - "check frontmatter"
  - "audit frontmatter"
  - "fix missing frontmatter"
tools:
  - list_pages
  - get_page
  - put_page
  - search
mutating: true
---

# Validate Frontmatter

## Contract

This skill guarantees:
- All `skills/*/SKILL.md` files are audited for `name`, `version`, `description`, and `triggers`.
- All `brain/wiki/*.md` files are audited for `volatility`, `refresh_cadence`, and `last_refreshed`.
- Reporting of missing or malformed frontmatter.
- Automated or semi-automated fixing of missing fields when defaults are known.

## Phases

1. **Target Selection.** Determine if auditing `skills` or `wiki`.
2. **Scan.** List all files in the target directory recursively.
3. **Audit.** For each file:
   - Parse YAML frontmatter.
   - Check against the required schema for that target.
   - Record errors and warnings.
4. **Report.** Present a summary of issues to the user.
5. **Fix.** (Optional/Interactive) Apply fixes for missing fields.

## Output Format

A markdown report listing:
- File path
- Missing fields
- Status (Fixed/Warning/Error)

## Anti-Patterns

- Overwriting existing frontmatter with incorrect values.
- Skipping files that don't have frontmatter (should report as error).
- Hardcoding absolute paths (use project root relative paths).
- Applying fixes without user approval if the values are not deterministic.

## Tools Used

- `list_pages`: List wiki entries.
- `get_page`: Read file content.
- `put_page`: Write updated content.
- `search`: Find files by keyword.
