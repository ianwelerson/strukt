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

// Import from VS Code (D4.5) in the packaged app against the real REH: the preview, the
// import, and a space's workbench starting with the imported settings. Open VSX is not
// asked (every extension reads as missing), so the test never reaches the network.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;
test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

let home: string;
let daemon: RunningDaemon | undefined;

test.beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-import-')));
  const user = path.join(home, 'vscode', 'User');
  mkdirSync(path.join(user, 'snippets'), { recursive: true });
  writeFileSync(
    path.join(user, 'settings.json'),
    '{\n  // light, so the app visibly follows\n  "workbench.colorTheme": "Default Light Modern",\n  "someTool.apiKey": "fake",\n}\n',
  );
  writeFileSync(
    path.join(user, 'keybindings.json'),
    '[{ "key": "cmd+k cmd+t", "command": "workbench.action.selectTheme" }]',
  );
  writeFileSync(
    path.join(user, 'snippets', 'typescript.json'),
    '{ "Log": { "prefix": "log", "body": ["x"] } }',
  );
  const extensions = path.join(home, 'vscode', 'extensions');
  mkdirSync(extensions);
  writeFileSync(
    path.join(extensions, 'extensions.json'),
    JSON.stringify([{ identifier: { id: 'some.private-extension' }, version: '1.0.0' }]),
  );

  const repo = path.join(home, 'repo');
  mkdirSync(repo);
  writeFileSync(path.join(repo, 'README.md'), '# Hello\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });
  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  const project = core.projects.create({ repoPath: repo, name: 'repo' });
  const space = core.spaces.create({
    projectId: project.id,
    title: 'Imported look',
    branch: 'main',
    base: 'main',
  });
  database.db
    .update(spaces)
    .set({ worktreePath: repo, status: 'ready' })
    .where(eq(spaces.id, space.id))
    .run();
  database.close();

  const started = await runDaemon({
    home,
    log: createLogger({ level: 'silent' }),
    vscode: { userDir: user, extensionsDir: extensions },
    lookupExtension: async () => ({ found: false }),
    editorDefaultLook: false,
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
});

test.afterAll(async () => {
  await daemon?.stop('asked');
  rmSync(home, { recursive: true, force: true });
});

test('previews and imports VS Code settings, which every editor then uses', async () => {
  test.setTimeout(120_000);
  const app = await electron.launch({
    executablePath,
    // Its own Electron profile, so a Strukt you have open doesn't hold the single-instance lock.
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home },
  });
  const win = await app.firstWindow();
  await expect(win.getByTestId('app')).toBeVisible();

  await win.getByRole('button', { name: 'Search and switch' }).click();
  await win.getByRole('combobox', { name: 'Search or run a command' }).fill('Settings');
  await win
    .getByRole('option', { name: /Settings/ })
    .first()
    .click();
  await win
    .getByRole('navigation', { name: 'Settings sections' })
    .getByRole('button', { name: 'Editor' })
    .click();
  await win.getByRole('button', { name: 'Import…' }).click();

  const dialog = win.getByRole('dialog', { name: 'Import from VS Code' });
  await expect(dialog.getByText('1 setting', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByText(/look like secrets: someTool\.apiKey/)).toBeVisible();
  await expect(dialog.getByText('0 of 1 found on Open VSX.')).toBeVisible();
  await expect(dialog.getByText('Not on Open VSX')).toBeVisible();
  await win.screenshot({ path: path.join(import.meta.dirname, '../test-results/editor-import.png') });
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog.getByText('0 extensions installed')).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(win.getByText(/^Settings, keybindings, snippets and 1 extension\./)).toBeVisible();

  const kept = readFileSync(path.join(home, 'editor', 'user', 'settings.json'), 'utf8');
  expect(kept).toContain('Default Light Modern');
  expect(kept).not.toContain('apiKey');

  // A space's editor starts with them; the app follows its light theme.
  await win.getByRole('button', { name: 'Search and switch' }).click();
  await win.getByRole('combobox', { name: 'Search or run a command' }).fill('Imported look');
  await win.getByRole('option').first().click();
  const frame = win.frameLocator('iframe[title="Editor for Imported look"]');
  await expect(frame.locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => win.evaluate(() => document.documentElement.style.getPropertyValue('--bg')), {
      timeout: 20_000,
    })
    .toBe('#ffffff');

  await win.evaluate(() => localStorage.clear());
  await app.close();
});
