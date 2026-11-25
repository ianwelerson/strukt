import { createLogger } from '@strukt/shared';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunManager, plainText } from './run';

const log = createLogger({ level: 'silent' });
const managers: ReturnType<typeof createRunManager>[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.stopAll()));
});

const until = async (check: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 20));
  }
};

function manager() {
  const m = createRunManager({ log });
  managers.push(m);
  return m;
}

describe('run commands', () => {
  it("runs in the space's folder with its port and keeps the output", async () => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-run-')));
    const run = manager();
    expect(run.status('s1').state).toBe('idle');
    const started = run.start('s1', {
      command: 'echo "port $PORT in $(pwd)"; printf "\\033[32mready\\033[0m\\n"; exit 3',
      cwd,
      port: 56010,
    });
    expect(started).toMatchObject({
      state: 'running',
      command: expect.stringContaining('echo'),
      port: 56010,
    });
    await until(() => run.status('s1').state !== 'running');
    const done = run.status('s1');
    expect(done).toMatchObject({ state: 'failed', exitCode: 3 });
    expect(done.lines.map((l) => l.text)).toEqual([
      expect.stringMatching(/^\$ echo/),
      `port 56010 in ${cwd}`,
      'ready',
      'Exited with 3.',
    ]);
    // Only what is new after a line number.
    expect(run.status('s1', done.lines[1]!.seq).lines.map((l) => l.text)).toEqual([
      'ready',
      'Exited with 3.',
    ]);
  });

  it('stops the command and what it started, and restarts it', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'strukt-run-'));
    const run = manager();
    run.start('s1', { command: 'sleep 30 & echo started; wait', cwd, port: null });
    await until(() => run.status('s1').lines.some((l) => l.text === 'started'));
    const pid = run.status('s1').pid!;
    // A second start while running leaves the first alone.
    expect(run.start('s1', { command: 'echo other', cwd, port: null }).pid).toBe(pid);
    const stopped = await run.stop('s1');
    expect(stopped.state).toBe('stopped');
    expect(stopped.lines.at(-1)?.text).toBe('Stopped.');
    expect(() => process.kill(-pid, 0)).toThrow();

    const again = await run.restart('s1', { command: 'echo again; sleep 30', cwd, port: null });
    expect(again.state).toBe('running');
    // Line numbers keep counting, so a reader asking for new lines sees the new run.
    expect(again.lastSeq).toBeGreaterThan(stopped.lastSeq);
    await run.stopAll();
    expect(run.status('s1').state).toBe('stopped');
  });

  it('strips terminal colors', () => {
    expect(plainText('\x1b[1m\x1b[32m✓\x1b[39m\x1b[22m ok')).toBe('✓ ok');
  });
});
