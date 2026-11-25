import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const bin = fileURLToPath(new URL('../bin/strukt.js', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'strukt-bin-'));

function strukt(...args: string[]) {
  const r = spawnSync(process.execPath, [bin, ...args], {
    env: { ...process.env, STRUKT_HOME: home },
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

afterAll(() => {
  strukt('daemon', 'stop');
  rmSync(home, { recursive: true, force: true });
});

describe('the strukt binary', { timeout: 60_000 }, () => {
  it('starts, reports and stops a real daemon', () => {
    expect(strukt('status').code).toBe(3);
    const start = strukt('daemon', 'start', '--json');
    expect(start.code).toBe(0);
    const { pid, started } = JSON.parse(start.out) as { pid: number; started: boolean };
    expect(started).toBe(true);
    expect(strukt('status').out).toContain(`pid ${pid}`);
    expect(strukt('daemon', 'stop').code).toBe(0);
  });
});
