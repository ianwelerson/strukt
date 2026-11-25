/**
 * Code Review's diff wraps long lines instead of cutting them off, so a narrow pane still shows
 * every character of the change, and a line number stays on its line's first row.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contrast, DARK_TOKENS, TEXT_CONTRAST } from '@strukt/ui-kit';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '../src/codereview/CodeReview.module.css'), 'utf8');
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at));
};

describe('diff lines', () => {
  it('wrap rather than end in an ellipsis', () => {
    const line = rule('.drow > span');
    expect(line).toContain('white-space: pre-wrap');
    expect(line).not.toContain('text-overflow');
    expect(line).not.toContain('overflow: hidden');
  });

  it('keep the number at the top of a wrapped line', () => {
    expect(rule('.drow > .ln')).toContain('align-self: start');
  });

  it('number lines at text contrast, quieter than the code', () => {
    // fg-lo is held at 4.5:1 or more in every theme. Muted (2.9:1 in dark) is not.
    expect(rule('.drow > .ln')).toContain('color: var(--fg-lo)');
    expect(rule('.drow > span')).toContain('color: var(--fg)');
    expect(TEXT_CONTRAST['fg-lo']).toBeGreaterThanOrEqual(4.5);
    expect(contrast(DARK_TOKENS['fg-lo'], DARK_TOKENS.bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('show a + on a number you can comment on, on hover and on keyboard focus', () => {
    const plus = rule('.drow > .ln:enabled:hover::before,\n.drow > .ln:focus-visible::before');
    expect(plus).toContain("content: '+'");
    const focus = css.slice(css.lastIndexOf('.drow > .ln:focus-visible {'));
    expect(focus.slice(0, focus.indexOf('}'))).toContain('outline: 2px solid var(--accent)');
  });
});
