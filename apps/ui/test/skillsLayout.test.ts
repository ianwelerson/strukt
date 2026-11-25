/**
 * Skills' Installed column at 860 px (checked in a browser; jsdom has no layout): the column is
 * about 240 px there, so each skill's name keeps its own line and its note goes under it, instead
 * of both squeezing to a few letters.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '../src/skills/Catalog.module.css'), 'utf8');
const rule = (selector: string) =>
  new RegExp(`(^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[2] ?? '';

describe('Skills installed column', () => {
  it('sizes its rows from the column, not the window', () => {
    expect(rule('.side')).toContain('container: side / inline-size');
    const narrow = /@container side \(max-width: 320px\) \{([\s\S]*)\}\s*$/.exec(css)?.[1] ?? '';
    expect(narrow).toMatch(/\.row \{[^}]*flex-wrap: wrap/);
    expect(narrow).toMatch(/\.row b \{[^}]*flex: 1 1 100%/);
    expect(narrow).toMatch(/\.row small \{[^}]*margin-left: 0/);
  });

  it('comes after the rules it narrows, so it wins', () => {
    expect(css.lastIndexOf('@container side')).toBeGreaterThan(css.lastIndexOf('\n.row small {'));
  });
});
