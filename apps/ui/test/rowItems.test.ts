/**
 * Items that share a line stay on it. jsdom doesn't lay out, so these read the CSS: pills and
 * buttons never wrap their label or get squeezed, and the rows people asked to keep on one line
 * (toolbars, card headers and bottoms, meta lines) don't wrap. `scripts/wrap-check.mjs` checks the
 * same thing in a real browser, screen by screen.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '../src');
const KIT = join(__dirname, '../../../packages/ui-kit/src');
const PILL = /^\.([A-Za-z]*(?:[Bb]adge|[Pp]ill|[Tt]ag|[Cc]hip|kbd))\s*\{\n([\s\S]*?)^\}/gm;

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith('.css') ? [path] : [];
  });
}

/** The body of the first top-level rule for exactly this selector. */
function rule(file: string, selector: string): string {
  const css = readFileSync(file, 'utf8');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`^${escaped} \\{\\n([\\s\\S]*?)^\\}`, 'm').exec(css);
  if (!m) throw new Error(`${selector} not found in ${file}`);
  return m[1]!;
}

describe('items on a line', () => {
  it('keeps every pill, badge, tag, chip and key on one line, at its size unless it shortens', () => {
    const bad: string[] = [];
    let seen = 0;
    for (const file of [SRC, KIT].flatMap(cssFiles))
      for (const [, name, body] of readFileSync(file, 'utf8').matchAll(PILL)) {
        if (/display:\s*(block|none|contents|grid)/.test(body!)) continue;
        seen++;
        const where = `${file.split('/src/')[1]} .${name}`;
        if (!/white-space:\s*nowrap/.test(body!)) bad.push(`${where}: no white-space: nowrap`);
        // A chip that shortens on purpose says so with min-width or max-width (and an ellipsis inside).
        const shortens = /min-width:\s*0|max-width/.test(body!);
        if (!shortens && !/flex(-shrink)?:\s*(none|0)\b/.test(body!)) bad.push(`${where}: can be squeezed`);
      }
    expect(seen).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });

  it('never squeezes a kit button or wraps its label', () => {
    const body = rule(join(KIT, 'components/Button.module.css'), '.button');
    expect(body).toMatch(/white-space:\s*nowrap/);
    expect(body).toMatch(/flex-shrink:\s*0/);
  });

  it('keeps toolbars, card headers, card bottoms and meta lines on one line', () => {
    const rows: [string, string][] = [
      [join(KIT, 'components/Cards.module.css'), '.actions'],
      [join(KIT, 'components/Surfaces.module.css'), '.dialogFoot'],
      [join(SRC, 'work/Work.module.css'), '.wbar'],
      [join(SRC, 'work/Work.module.css'), '.hctl'],
      [join(SRC, 'work/Work.module.css'), '.r2'],
      [join(SRC, 'skills/Catalog.module.css'), '.bar'],
      [join(SRC, 'skills/Catalog.module.css'), '.title'],
      [join(SRC, 'skills/Catalog.module.css'), '.meta'],
      [join(SRC, 'codereview/CodeReview.module.css'), '.row'],
      [join(SRC, 'codereview/CodeReview.module.css'), '.btns'],
      [join(SRC, '../../../packages/ui-kit/src/builder/Dashboards.module.css'), '.dh'],
      [join(SRC, '../../../packages/ui-kit/src/builder/Dashboards.module.css'), '.barScroll'],
      [join(SRC, 'ai/Ai.module.css'), '.chActions'],
    ];
    const wrapping = rows
      .filter(([file, selector]) => !/flex-wrap:\s*nowrap/.test(rule(file, selector)))
      .map(([file, selector]) => `${file.split('/src/')[1]} ${selector}`);
    expect(wrapping).toEqual([]);
  });

  it('lets a settings row put its control under the label only when the section is narrow', () => {
    const css = readFileSync(join(SRC, 'views/Views.module.css'), 'utf8');
    expect(rule(join(SRC, 'views/Views.module.css'), '.setIn')).toMatch(
      /container:\s*setting \/ inline-size/,
    );
    expect(css).toMatch(/@container setting \(max-width: \d+px\) \{\n {2}\.frow \{/);
  });
});
