/**
 * Activity's vitals at 1280 to 1920 px (checked in a browser; jsdom has no layout): they keep
 * one row while each card gets about 165 px, go three to a row below that, and wrap long notes
 * inside the card instead of cutting them.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '../src/views/Activity.module.css'), 'utf8');
const rule = (selector: string) =>
  new RegExp(`(^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[2] ?? '';

describe('Activity vitals layout', () => {
  it('sizes the row from the body, not the window', () => {
    expect(rule('.body')).toContain('container: activity / inline-size');
    expect(rule('.vitals')).toMatch(/grid-auto-flow: column/);
    expect(css).toMatch(/@container activity \(max-width: 1040px\)[^@]*repeat\(3,/);
    expect(css).toMatch(/@container activity \(max-width: 520px\)[^@]*repeat\(2,/);
  });

  it('wraps values and labels instead of cutting them', () => {
    for (const sel of ['.v', '.k', '.kt']) {
      expect(rule(sel), sel).not.toMatch(/text-overflow: ellipsis/);
      expect(rule(sel), sel).not.toMatch(/white-space: nowrap/);
    }
  });
});
