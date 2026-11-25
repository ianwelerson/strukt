import { _electron as electron, expect, test } from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh } from '@strukt/editor';
import { createLogger, struktPaths } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The default look (D4.4): with no theme of your own, the first editor start installs One Dark
// Pro and vscode-icons from Open VSX, and the whole app follows One Dark Pro Night Flat. This
// one needs Open VSX, so it is skipped offline.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;
test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

let home: string;
let daemon: RunningDaemon | undefined;
let online = false;

test.beforeAll(async () => {
  online = await fetch('https://open-vsx.org/api/zhuangtongfa/material-theme', {
    signal: AbortSignal.timeout(5_000),
  })
    .then((r) => r.ok)
    .catch(() => false);
  if (!online) return;
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-look-')));
  const repo = path.join(home, 'repo');
  mkdirSync(repo);
  writeFileSync(path.join(repo, 'index.ts'), 'export const answer = 42;\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });
  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  const project = core.projects.create({ repoPath: repo, name: 'repo' });
  const space = core.spaces.create({
    projectId: project.id,
    title: 'First look',
    branch: 'main',
    base: 'main',
  });
  database.db
    .update(spaces)
    .set({ worktreePath: repo, status: 'ready' })
    .where(eq(spaces.id, space.id))
    .run();
  database.close();
  const started = await runDaemon({ home, log: createLogger({ level: 'silent' }) });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
});

test.afterAll(async () => {
  await daemon?.stop('asked');
  if (home) rmSync(home, { recursive: true, force: true });
});

test('starts the first editor in One Dark Pro Night Flat with vscode-icons, then one light theme for all', async () => {
  test.skip(!online, 'Open VSX is not reachable');
  test.setTimeout(180_000);
  const app = await electron.launch({
    executablePath,
    // Its own Electron profile, so a Strukt you have open doesn't hold the single-instance lock.
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home },
  });
  const win = await app.firstWindow();
  await expect(win.getByTestId('app')).toBeVisible();
  await win.getByRole('button', { name: 'Search and switch' }).click();
  await win.getByRole('combobox', { name: 'Search or run a command' }).fill('First look');
  await win.getByRole('option').first().click();
  const frame = win.frameLocator('iframe[title="Editor for First look"]');
  await expect(frame.locator('.monaco-workbench')).toBeVisible({ timeout: 90_000 });

  const settings = readFileSync(path.join(home, 'editor', 'user', 'settings.json'), 'utf8');
  expect(settings).toContain('One Dark Pro Night Flat');
  expect(settings).toContain('vscode-icons');
  // The theme bridge: the app takes the theme's background.
  await expect
    .poll(() => win.evaluate(() => document.documentElement.style.getPropertyValue('--bg')), {
      timeout: 30_000,
    })
    .toBe('#16191d');
  // vscode-icons draws the explorer's file icons.
  await expect(frame.locator('.monaco-workbench.vs-dark')).toBeVisible();
  await expect(frame.locator('.file-icon-themable-tree.show-file-icons').first()).toBeVisible({
    timeout: 20_000,
  });
  await win.screenshot({ path: path.join(import.meta.dirname, '../test-results/editor-look.png') });

  // One theme for the app and every editor (ADR 0036): pick a light one in Settings › Appearance.
  await win.getByRole('button', { name: 'Search and switch' }).click();
  await win.getByRole('combobox', { name: 'Search or run a command' }).fill('Settings');
  await win
    .getByRole('option', { name: /^Settings/ })
    .first()
    .click();
  await win
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: 'Appearance' })
    .click();
  await win.getByRole('button', { name: 'Change…' }).click();
  const picker = win.getByRole('dialog', { name: 'Choose a theme' });
  await picker
    .getByRole('list', { name: 'Installed themes' })
    .getByRole('button', { name: /^Light Modern/ })
    .click();
  await expect
    .poll(() => win.evaluate(() => document.documentElement.dataset.theme), { timeout: 10_000 })
    .toBe('light');
  expect(readFileSync(path.join(home, 'editor', 'user', 'settings.json'), 'utf8')).toContain('Light Modern');
  await picker.getByRole('button', { name: 'Done' }).click();
  // The space's editor takes it too.
  await win.getByRole('button', { name: 'Search and switch' }).click();
  await win.getByRole('combobox', { name: 'Search or run a command' }).fill('First look');
  await win.getByRole('option').first().click();
  await expect(frame.locator('.monaco-workbench.vs')).toBeVisible({ timeout: 20_000 });
  await win.screenshot({ path: path.join(import.meta.dirname, '../test-results/editor-look-light.png') });
  await win.evaluate(() => localStorage.clear());
  await app.close();
});
