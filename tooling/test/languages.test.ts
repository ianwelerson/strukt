/**
 * The website's language list (apps/site/src/languages.ts) comes from the evidence table in
 * docs/testing/languages.md. These tests read the table and fail when the site claims more, or
 * less, than the table shows.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILT_IN,
  HIGHLIGHTED,
  LANGUAGE_GROUPS,
  NOT_PROVEN,
  WITH_EXTENSION,
} from '../../apps/site/src/languages';
import { ROOT } from '../docs/generate';

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

type Row = Record<string, string>;

/** The rows of the table under "## The table", by column heading. */
const tableRows = (): Row[] => {
  const md = read('docs/testing/languages.md');
  const section = md.split('## The table')[1]!.split('\n## ')[0]!;
  const lines = section.split('\n').filter((l) => l.startsWith('|'));
  const cells = (l: string) =>
    l
      .slice(1, -1)
      .split('|')
      .map((c) => c.trim());
  const head = cells(lines[0]!);
  return lines.slice(2).map((l) => Object.fromEntries(cells(l).map((c, i) => [head[i]!, c])));
};

/** The site's names for a table row. */
const SITE_NAMES: Record<string, string[]> = {
  'React (TSX)': ['React'],
  'HTML and CSS': ['HTML', 'CSS'],
  'C and C++': ['C/C++'],
};
const namesOf = (row: Row) => SITE_NAMES[row.Language!] ?? [row.Language!];

const rows = tableRows();
const native = (r: Row) => /^Native\b/.test(r.Tier!);
const sorted = (a: readonly string[]) => [...a].sort();

describe('the site’s languages', () => {
  it('reads a table with every column it needs', () => {
    expect(rows.length).toBeGreaterThan(10);
    for (const col of [
      'Language',
      'Highlighting, nothing installed',
      'Extension (Open VSX) and its server',
      'With the extension',
      'IntelliSense and completion',
      'Diagnostics',
      'Tier',
    ])
      expect(rows[0], col).toHaveProperty([col]);
  });

  it('lists as built in exactly the Native rows', () => {
    expect(sorted(BUILT_IN)).toEqual(sorted(rows.filter(native).flatMap(namesOf)));
  });

  it('lists as highlighted exactly the other rows highlighted with nothing installed', () => {
    const highlighted = rows.filter(
      (r) => !native(r) && /\byes\b/i.test(r['Highlighting, nothing installed']!),
    );
    expect(sorted(HIGHLIGHTED)).toEqual(sorted(highlighted.flatMap(namesOf)));
  });

  it('calls a language proven with its extension only when the table shows completion and errors', () => {
    const proven = rows.filter(
      (r) =>
        !native(r) &&
        /^Yes\b/.test(r['With the extension']!) &&
        /^Yes\b/.test(r['IntelliSense and completion']!) &&
        /^Yes\b/.test(r.Diagnostics!),
    );
    const row = (name: string) =>
      proven.find((r) => r.Language === name || r.Language!.startsWith(`${name} `));
    for (const l of WITH_EXTENSION) {
      const r = row(l.name);
      expect(r, l.name).toBeDefined();
      // The server it names is the one the table installed.
      if (l.using)
        expect(r!['Extension (Open VSX) and its server']!.toLowerCase(), l.name).toContain(
          l.using.toLowerCase(),
        );
    }
    expect(WITH_EXTENSION.length).toBe(proven.length);
    // Every other row that needs an extension is named as not proven.
    const rest = rows.filter((r) => !native(r) && !proven.includes(r));
    expect(sorted(NOT_PROVEN)).toEqual(sorted(rest.flatMap(namesOf)));
  });

  it('renders every list on the page, and says Claude works in any language', () => {
    const text = LANGUAGE_GROUPS.map((g) => g.p).join('\n');
    for (const name of [...BUILT_IN, ...HIGHLIGHTED, ...NOT_PROVEN, ...WITH_EXTENSION.map((l) => l.name)])
      expect(text, name).toContain(name);
    expect(LANGUAGE_GROUPS.map((g) => g.h)).toContain('Claude works in any language');
    const page = read('apps/site/src/pages/index.astro');
    expect(page).toMatch(/from '\.\.\/languages'/);
    expect(page).toContain('LANGUAGE_GROUPS.map(');
    // Right after the editor's own section.
    expect(page.indexOf('id="languages"')).toBeGreaterThan(page.indexOf('id="editor"'));
    expect(page.indexOf('id="languages"')).toBeLessThan(page.indexOf('id="engine"'));
  });
});
