import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { StruktBridge } from '@strukt/shared';

// A fresh packaged app with an empty data folder starts the bundled daemon itself, shows real
// data, leaves the daemon running when it quits, and finds it again on the next launch. The
// launcher in the bundle runs the CLI against the same daemon, and the app links it for you.
const app = path.resolve(import.meta.dirname, `../out/Strukt-darwin-${process.arch}/Strukt.app`);
const executablePath = path.join(app, 'Contents/MacOS/Strukt');
const launcher = path.join(app, 'Contents/Resources/runtime/bin/strukt');
const helper = path.join(app, 'Contents/Frameworks/Strukt Engine.app/Contents/MacOS/Strukt Engine');

test.skip(!existsSync(executablePath), 'Run `pnpm package` first');

let home: string;
test.beforeAll(() => {
  // Short: the socket path must stay under 104 characters.
  home = mkdtempSync(path.join('/tmp', 'se-'));
});
test.afterAll(() => {
  // Stop the daemon this test started, whatever happened.
  try {
    execFileSync(launcher, ['daemon', 'stop'], { env: { ...process.env, STRUKT_HOME: home } });
  } catch {
    // Not running.
  }
  rmSync(home, { recursive: true, force: true });
});

const env = () => ({
  ...process.env,
  STRUKT_HOME: home,
  // The link goes under this HOME, not yours.
  HOME: home,
  // Don't unpack the editor server; this test opens no editor.
  STRUKT_PREPARE_EDITOR: '0',
});
const launch = (profile: string) =>
  electron.launch({ executablePath, args: [`--user-data-dir=${path.join(home, profile)}`], env: env() });
const runtimeInfo = () =>
  JSON.parse(readFileSync(path.join(home, 'daemon.json'), 'utf8')) as { pid: number; version: string };
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function engineOf(electronApp: ElectronApplication) {
  const win = await electronApp.firstWindow();
  await expect
    .poll(() => win.evaluate(() => (window as unknown as { strukt?: StruktBridge }).strukt?.engineStatus()), {
      timeout: 30_000,
    })
    .toBe('connected');
  return win;
}

test('starts the bundled daemon, which outlives the app and serves the CLI', async () => {
  test.setTimeout(120_000);
  expect(existsSync(path.join(home, 'daemon.json'))).toBe(false);

  const first = await launch('electron-1');
  const win = await engineOf(first);
  const { pid } = runtimeInfo();
  // Real data from the engine: its own pid, an empty project list, setup not done yet.
  const health = await win.evaluate(() =>
    (window as unknown as { strukt: StruktBridge }).strukt.query<{ pid: number; ok: boolean }>('health'),
  );
  expect(health).toMatchObject({ ok: true, pid });
  expect(
    await win.evaluate(() => (window as unknown as { strukt: StruktBridge }).strukt.query('projects.list')),
  ).toEqual([]);
  expect(
    await win.evaluate(() => (window as unknown as { strukt: StruktBridge }).strukt.query('setup.state')),
  ).toMatchObject({ done: false });
  // It runs as the engine helper, detached from the window (ADR 0024), and the app binary can't
  // run scripts at all: its RunAsNode fuse is off.
  expect(execFileSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8' }).trim()).toBe(helper);
  const fuses = await getCurrentFuseWire(executablePath);
  expect(fuses[FuseV1Options.RunAsNode]).toBe(FuseState.DISABLE);

  // Linking the strukt command (after the window's confirm) points ~/.local/bin/strukt at the launcher.
  const link = await win.evaluate(() =>
    (window as unknown as { strukt: StruktBridge }).strukt.setCliLink(true, true),
  );
  expect(link).toMatchObject({ state: 'linked', path: '~/.local/bin/strukt' });
  expect(readlinkSync(path.join(home, '.local/bin/strukt'))).toBe(launcher);

  await first.close();
  // Quitting the app leaves the engine running.
  expect(alive(pid)).toBe(true);

  // The CLI, through the link, talks to the same daemon.
  const status = execFileSync(path.join(home, '.local/bin/strukt'), ['status'], {
    env: env(),
    encoding: 'utf8',
  });
  expect(status).toContain(`pid ${pid}`);
  const doctor = execFileSync(launcher, ['doctor'], { env: env(), encoding: 'utf8' });
  expect(doctor).toMatch(/^[✓!✗] git/m);

  // The next launch connects to it instead of starting another.
  const second = await launch('electron-2');
  const again = await engineOf(second);
  expect(
    await again.evaluate(() =>
      (window as unknown as { strukt: StruktBridge }).strukt.query<{ pid: number }>('health'),
    ),
  ).toMatchObject({ pid });

  // Restart the engine: a new daemon, still connected.
  expect(
    await again.evaluate(() => (window as unknown as { strukt: StruktBridge }).strukt.restartEngine(true)),
  ).toBe('connected');
  const restarted = runtimeInfo().pid;
  expect(restarted).not.toBe(pid);
  await expect.poll(() => alive(pid)).toBe(false);
  await second.close();
  expect(alive(restarted)).toBe(true);
});
