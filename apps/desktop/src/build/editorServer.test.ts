import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { stageEditorServer, tarballArch } from './editorServer';

const root = mkdtempSync(path.join(tmpdir(), 'strukt-editor-server-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ARM = 'vscodium-reh-darwin-arm64-1.143.17232.tar.gz';
const X64 = 'vscodium-reh-darwin-x64-1.143.17232.tar.gz';

describe('editor server per Mac type', () => {
  it('reads the arch from the tarball name', () => {
    expect(tarballArch(ARM)).toBe('arm64');
    expect(tarballArch(X64)).toBe('x64');
    expect(tarballArch(`${X64}.partial`)).toBeNull();
    expect(tarballArch('notes.txt')).toBeNull();
  });

  it('ships only the tarball for the arch being built', () => {
    const from = path.join(root, 'from');
    mkdirSync(from);
    for (const name of [ARM, X64, `${ARM}.partial`]) writeFileSync(path.join(from, name), name);
    const to = path.join(root, 'to');
    mkdirSync(to);
    writeFileSync(path.join(to, 'stale.tar.gz'), 'old');

    expect(stageEditorServer({ from, to, arch: 'x64' })).toEqual([X64]);
    expect(readdirSync(to)).toEqual([X64]);
    expect(stageEditorServer({ from, to, arch: 'arm64' })).toEqual([ARM]);
    expect(readdirSync(to)).toEqual([ARM]);
    expect(stageEditorServer({ from, to, arch: 'universal' })).toEqual([ARM, X64]);
  });

  it('leaves an empty folder when there is no tarball', () => {
    const to = path.join(root, 'empty');
    expect(stageEditorServer({ from: path.join(root, 'missing'), to, arch: 'arm64' })).toEqual([]);
    expect(existsSync(to)).toBe(true);
  });
});
