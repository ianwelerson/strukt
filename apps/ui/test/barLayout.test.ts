/**
 * The narrow bar (checked in a browser at 860, 1,000 and 1,440 px; jsdom has no layout): the
 * bar's own width decides. Under 900 px the switch leaves the center so the title keeps its room,
 * and the title is cut first. Under 600 px the state pill shows only its icon.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const bar = readFileSync(join(__dirname, '../src/shell/TopBar.module.css'), 'utf8');
const views = readFileSync(join(__dirname, '../src/views/Views.module.css'), 'utf8');
const rule = (css: string, selector: string) =>
  new RegExp(`(^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[2] ?? '';

describe('the narrow bar', () => {
  it('sizes from the bar, and moves the switch beside the actions under 900 px', () => {
    expect(rule(bar, '.bar')).toContain('container: bar / inline-size');
    expect(bar).toMatch(
      /@container bar \(max-width: 900px\) \{\s*\.grid \{\s*grid-template-columns: minmax\(0, 1fr\) auto auto;/,
    );
    expect(bar).toMatch(/\.l > \.title \{\s*min-width: 48px;/);
  });

  it('turns the state pill into its icon under 600 px, keeping its words for screen readers', () => {
    expect(rule(views, '.pillIc')).toContain('display: none');
    const tight = /@container bar \(max-width: 600px\) \{([\s\S]*?)\n\}/.exec(views)?.[1] ?? '';
    expect(tight).toMatch(/\.pillIc \{[^}]*display: block/);
    expect(tight).toMatch(/\.pillTx \{[^}]*clip-path: inset\(50%\)/);
  });
});
