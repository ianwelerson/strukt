import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boundedDiff, git, gitCapped } from '../src';

const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
let tmp: string;
const put = async (rel: string, content: string | Buffer) => {
  await mkdir(path.dirname(path.join(tmp, rel)), { recursive: true });
  await writeFile(path.join(tmp, rel), content);
};
const commit = async (msg: string) => {
  await git(['add', '-A'], { cwd: tmp });
  await git([...ident, 'commit', '-qm', msg], { cwd: tmp });
  return (await git(['rev-parse', 'HEAD'], { cwd: tmp })).trim();
};

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-bdiff-'));
  await git(['init', '-q', '-b', 'main', tmp], { cwd: tmp });
});
afterEach(() => rm(tmp, { recursive: true, force: true }));

describe('bounded diffs', () => {
  it('leaves out binary and huge files with their counts and diffs the rest', async () => {
    await put('src/a.ts', 'a\n');
    await put('gone.ts', 'bye\n');
    const base = await commit('base');
    await put('src/a.ts', 'A\n');
    await put('src/new file.ts', 'n\n');
    await rm(path.join(tmp, 'gone.ts'));
    await put('logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 0]));
    await put('dist/bundle.min.js', `${'x'.repeat(2 * 1024 * 1024)}\n`);
    await put('pnpm-lock.yaml', Array.from({ length: 6000 }, (_, i) => `line ${i}`).join('\n'));
    const head = await commit('head');

    const d = await boundedDiff(tmp, base, head, { maxBytes: 100_000 });
    expect(d.text).toContain('diff --git a/src/a.ts b/src/a.ts');
    expect(d.text).toContain('+A');
    expect(d.text).toContain('src/new file.ts');
    expect(d.text).toContain('-bye');
    expect(d.text).not.toContain('xxxx');
    expect(d.text).not.toContain('line 5999');
    expect(d.leftOut).toEqual([
      expect.objectContaining({ path: 'dist/bundle.min.js', why: 'large', added: 1, deleted: 0 }),
      expect.objectContaining({ path: 'logo.png', why: 'binary', added: null }),
      expect.objectContaining({ path: 'pnpm-lock.yaml', why: 'large', added: 6000 }),
    ]);
    expect(d.leftOut[0]!.bytes).toBeGreaterThan(2 * 1024 * 1024);
    expect(d.cut).toEqual([]);
  });

  it('stops at the byte budget and says which files did not fit', async () => {
    await put('README', 'r\n');
    const base = await commit('readme');
    for (const n of ['a', 'b', 'c', 'd']) await put(`${n}.ts`, `${n.repeat(2000)}\n`);
    const head = await commit('four');
    const d = await boundedDiff(tmp, base, head, { maxBytes: 4500 });
    expect(Buffer.byteLength(d.text)).toBeLessThanOrEqual(4500);
    expect(d.text).toContain('diff --git a/a.ts');
    expect(d.cut.length).toBeGreaterThan(0);
    expect(d.cut.at(-1)).toBe('d.ts');
  });

  it('reads at most maxBytes of any git output', async () => {
    await put('big.txt', 'y'.repeat(500_000));
    const sha = await commit('big');
    const r = await gitCapped(['show', `${sha}:big.txt`], { cwd: tmp, maxBytes: 1000 });
    expect(r).toEqual({ stdout: 'y'.repeat(1000), truncated: true });
    const small = await gitCapped(['rev-parse', 'HEAD'], { cwd: tmp, maxBytes: 1000 });
    expect(small).toEqual({ stdout: `${sha}\n`, truncated: false });
    await expect(gitCapped(['rev-parse', 'nope'], { cwd: tmp, maxBytes: 10 })).rejects.toThrow(/rev-parse/);
  });
});
