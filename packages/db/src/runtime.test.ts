import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// The daemon runs under Electron's Node in the app and under plain Node in dev and CI.
// The driver must load and work in both, so this test runs the real driver in each.
const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const script = join(pkgDir, 'scripts', 'runtime-check.ts');
const dir = mkdtempSync(join(tmpdir(), 'strukt-runtime-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function electronBinary(): string | null {
  try {
    const path = createRequire(join(pkgDir, '..', '..', 'package.json'))('electron') as unknown;
    return typeof path === 'string' && existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

function check(command: string, env: NodeJS.ProcessEnv, file: string) {
  const out = execFileSync(command, ['--import', 'tsx', script, join(dir, file)], {
    cwd: pkgDir,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return JSON.parse(out) as { node: string; electron: string | null; journal: string; hits: string[] };
}

describe('SQLite driver', () => {
  it('works under Node', () => {
    const result = check(process.execPath, {}, 'node.db');
    expect(result).toMatchObject({ electron: null, journal: 'wal', hits: ['s1'] });
  }, 60_000);

  const electron = electronBinary();
  // Electron runs headless here; CI's Linux runners skip it (the app is macOS only).
  it.skipIf(!electron || process.platform !== 'darwin')(
    "works under Electron's Node",
    () => {
      const result = check(electron!, { ELECTRON_RUN_AS_NODE: '1' }, 'electron.db');
      expect(result.electron).toMatch(/^\d+\./);
      expect(result).toMatchObject({ journal: 'wal', hits: ['s1'] });
    },
    60_000,
  );
});
