/**
 * Words set in a hue use its text token (`--green-tx`, `--yellow-tx`…), which reaches 4.5:1 in
 * dark and light themes. The bare hue is for fills, bars and dots.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '../src');

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsxFiles(path);
    return name.endsWith('.tsx') ? [path] : [];
  });
}

describe('inline text colors', () => {
  it('use a hue’s text token', () => {
    const bare: string[] = [];
    for (const file of tsxFiles(SRC)) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/\bcolor: 'var\(--(green|red|yellow|orange|blue|purple|cyan)\)'/.test(line))
            bare.push(`${file.slice(SRC.length + 1)}:${i + 1}`);
        });
    }
    expect(bare).toEqual([]);
  });
});
