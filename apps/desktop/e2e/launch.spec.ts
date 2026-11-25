import { _electron as electron, expect, test } from '@playwright/test';
import { existsSync, mkdtempSync } from 'node:fs';
import path from 'node:path';

// Launches the packaged app (pnpm package) the way a user would.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);

test.skip(!existsSync(executablePath), 'Run `pnpm package` first');

test('opens a sandboxed window that says when the engine is not running', async () => {
  // A fresh data folder and no engine it can start (the entry is missing). The app never shows
  // sample data: it says the engine isn't running. engine.spec.ts covers the bundled engine.
  const home = mkdtempSync(path.join('/tmp', 'sl-'));
  const app = await electron.launch({
    executablePath,
    // Its own Electron profile, so a Strukt you have open doesn't hold the single-instance lock.
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home, STRUKT_DAEMON_ENTRY: path.join(home, 'no-daemon.mjs') },
  });
  const win = await app.firstWindow();
  await expect(win.getByTestId('app')).toBeVisible();
  await expect(win.getByRole('heading', { name: 'Engine not running' })).toBeVisible({ timeout: 30_000 });
  await expect(win.getByText(path.join(home, 'logs', 'daemon.log'))).toBeVisible();
  await expect(win.getByRole('button', { name: 'Retry' })).toBeVisible();
  // No sample spaces anywhere, and nothing on the Dock.
  await expect(win.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  expect(await app.evaluate(({ app }) => app.dock?.getBadge())).toBe('');

  // Sandboxed and isolated: no Node in the page, only the preload bridge.
  const page = await win.evaluate(() => ({
    require: typeof (window as { require?: unknown }).require,
    process: typeof (globalThis as { process?: unknown }).process,
    platform: (window as { strukt?: { platform: string } }).strukt?.platform,
  }));
  expect(page).toEqual({ require: 'undefined', process: 'undefined', platform: 'darwin' });
  // A test data folder never asks your Keychain for Chromium's key: each test build is signed ad
  // hoc, so macOS would ask again, and unanswered, every WebSocket (the editor's) waits on it.
  expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch('use-mock-keychain'))).toBe(true);
  await app.close();
});
