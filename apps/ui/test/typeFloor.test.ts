/**
 * Nothing in the app is set under 11.5 px, the label size: every font size in the renderer's
 * stylesheets is a type token or a literal at or above it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '../src');
const FLOOR = 11.5;

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith('.css') ? [path] : [];
  });
}

describe('type floor', () => {
  it('sets no font under the label size', () => {
    const under: string[] = [];
    for (const file of cssFiles(SRC)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        const decl = /^\s*font(-size)?\s*:([^;]*)/.exec(line);
        if (!decl) return;
        for (const m of decl[2]!.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?)px(?!\s*\))/g)) {
          // In the `font` shorthand, a size after "/" is the line height.
          const before = decl[2]!.slice(0, m.index).trimEnd();
          if (before.endsWith('/')) continue;
          if (Number(m[1]) < FLOOR) under.push(`${file.slice(SRC.length + 1)}:${i + 1} ${line.trim()}`);
        }
      });
    }
    expect(under).toEqual([]);
  });
});
