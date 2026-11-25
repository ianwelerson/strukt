import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resultFile, toolFile } from '../src/ai/tools';

let base: string;
let space: string;
beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-tool-files-')));
  space = path.join(base, 'space');
  mkdirSync(path.join(space, 'reports'), { recursive: true });
  writeFileSync(path.join(space, 'reports', 'usage.md'), '# Usage\n');
  writeFileSync(path.join(base, 'outside.md'), 'no');
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('files a chat step names', () => {
  it('a call names its file relative to the space', () => {
    expect(toolFile({ file_path: path.join(space, 'src/a.ts') }, space)).toBe('src/a.ts');
    expect(toolFile({ path: 'docs/b.md' }, space)).toBe('docs/b.md');
  });

  it("a result that is one of the space's files names it", () => {
    expect(resultFile(path.join(space, 'reports', 'usage.md'), space)).toBe('reports/usage.md');
    expect(resultFile('  reports/usage.md\n', space)).toBe('reports/usage.md');
    expect(resultFile(`file://${path.join(space, 'reports', 'usage.md')}`, space)).toBe('reports/usage.md');
  });

  it('anything else names no file', () => {
    expect(resultFile('Done. Wrote reports/usage.md', space)).toBeUndefined();
    expect(resultFile('reports/usage.md\nreports/other.md', space)).toBeUndefined();
    expect(resultFile('reports/missing.md', space)).toBeUndefined();
    expect(resultFile('reports', space)).toBeUndefined();
    expect(resultFile('../outside.md', space)).toBeUndefined();
    expect(resultFile(path.join(base, 'outside.md'), space)).toBeUndefined();
    expect(resultFile('', space)).toBeUndefined();
  });
});
