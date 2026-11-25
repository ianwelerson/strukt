import { createLogger } from '@strukt/shared';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRunManager } from './run';
import { runAppTool } from './runTool';

const log = createLogger({ level: 'silent' });
const run = createRunManager({ log });
let cwd: string;
afterEach(async () => {
  await run.stopAll();
  if (cwd) rmSync(cwd, { recursive: true, force: true });
});

const until = async (check: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 20));
  }
};

function tool(command: string, allow = true) {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-runtool-')));
  const approve = vi.fn(async () => ({ allow }));
  const t = runAppTool(
    { run, approve, input: () => ({ command, cwd, port: 41230 }), wait: () => Promise.resolve() },
    'sp1',
  );
  return { t, approve };
}

describe('run_app: the space run command for its agent', () => {
  it('starts after the user allows it, reads the output the Run tab shows, and stops it', async () => {
    const { t, approve } = tool('echo "listening on $PORT"; sleep 30');
    expect((await t.run({})).text).toMatch(/has not run yet/);
    const started = await t.run({ action: 'start' });
    expect(approve).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Start echo "listening on $PORT"; sleep 30?' }),
    );
    expect(started.isError).toBeUndefined();
    await until(() => run.status('sp1').lines.some((l) => l.text.includes('listening on 41230')));
    const status = await t.run({ action: 'status' });
    expect(status.text).toMatch(/is running\. PORT is 41230/);
    expect(status.text).toContain('listening on 41230');
    // Only what is new after a line number.
    const last = run.status('sp1').lastSeq;
    expect((await t.run({ after: last })).text).toMatch(/No output yet/);
    // A second start doesn't ask again or start twice.
    expect((await t.run({ action: 'start' })).text).toMatch(/^Already running/);
    expect(approve).toHaveBeenCalledTimes(1);
    expect((await t.run({ action: 'stop' })).text).toMatch(/was stopped/);
    expect(run.status('sp1').state).toBe('stopped');
  });

  it('starts nothing when the user says no', async () => {
    const { t } = tool('sleep 30', false);
    const r = await t.run({ action: 'start' });
    expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/didn't allow/) });
    expect(run.status('sp1').state).not.toBe('running');
  });

  it('says why when the project has no run command', async () => {
    const t = runAppTool(
      { run, approve: vi.fn(), input: () => ({ error: 'This project has no run command.' }) },
      'sp2',
    );
    expect(await t.run({ action: 'start' })).toEqual({
      text: 'This project has no run command.',
      isError: true,
    });
    expect((await t.run({ action: 'nope' })).isError).toBe(true);
  });
});
