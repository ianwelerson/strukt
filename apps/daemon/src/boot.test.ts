import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { boot } from './boot';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('boot', () => {
  it('creates a private data folder, reads config and logs to a file', () => {
    const home = join(mkdtempSync(join(tmpdir(), 'strukt-boot-')), 'home');
    dirs.push(home);
    const ctx = boot({ home });
    expect(ctx.paths.home).toBe(home);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(ctx.config.daemon.idleShutdownMinutes).toBe(10);
    ctx.log.info({ token: 'secret-value' }, 'booted');
    ctx.log.flush();
    const text = readFileSync(ctx.paths.daemonLog, 'utf8');
    expect(text).toContain('booted');
    expect(text).not.toContain('secret-value');
  });

  it('uses config.json values', () => {
    const home = mkdtempSync(join(tmpdir(), 'strukt-boot-'));
    dirs.push(home);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ daemon: { idleShutdownMinutes: 2 } }));
    expect(boot({ home }).config.daemon.idleShutdownMinutes).toBe(2);
  });
});
