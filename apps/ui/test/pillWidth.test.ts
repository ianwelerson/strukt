/**
 * Pills, badges, chips and segmented controls are as wide as their content (R3-1). Inside a
 * column flex or a grid, an inline-flex or inline element is stretched to the full width unless
 * it says otherwise, so every such rule in the app and the kit sets `width: fit-content`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOTS = [join(__dirname, '../src'), join(__dirname, '../../../packages/ui-kit/src')];
const PILL = /^\.([A-Za-z]*(?:[Bb]adge|[Pp]ill|[Tt]ag|[Cc]hip|segmented|kbd))\s*\{\n([\s\S]*?)^\}/gm;

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith('.css') ? [path] : [];
  });
}

describe('pill-like elements never stretch', () => {
  it('sets width: fit-content on every badge, pill, tag, chip and segmented control', () => {
    const missing: string[] = [];
    let seen = 0;
    for (const file of ROOTS.flatMap(cssFiles))
      for (const [, name, body] of readFileSync(file, 'utf8').matchAll(PILL)) {
        // A block-level or fixed-size element, or a container of several, is left alone.
        if (/display:\s*(block|none|contents)/.test(body!) || /(^|\n)\s*width:(?!\s*fit-content)/.test(body!))
          continue;
        seen++;
        if (!/width:\s*fit-content/.test(body!)) missing.push(`${file.split('/src/')[1]} .${name}`);
      }
    expect(seen).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });
});
