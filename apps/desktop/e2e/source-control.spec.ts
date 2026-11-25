import { _electron as electron, expect, test } from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh } from '@strukt/editor';
import { createLogger, struktPaths } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Source control in a space shows git: the space is a git worktree (its `.git` is a file), the
// built-in git extension runs in the server's extension host, and strukt-vscode's own source
// control for the AI's changes runs beside it in the frame without taking git's place.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;
test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

const TITLE = 'Change the price';
let home: string;
let daemon: RunningDaemon | undefined;

test.beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-scm-')));
  const repo = path.join(home, 'repo');
  mkdirSync(repo);
  writeFileSync(path.join(repo, 'price.ts'), 'export const price = 10;\n');
  const git = (args: string[], cwd = repo) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd });
  git(['init', '-q', '-b', 'main']);
  git(['add', '.']);
  git(['commit', '-qm', 'init']);
  const worktree = path.join(home, 'spaces', 'price');
  mkdirSync(path.dirname(worktree), { recursive: true });
  git(['worktree', 'add', '-q', '-b', 'change-price', worktree, 'main']);
  writeFileSync(path.join(worktree, 'price.ts'), 'export const price = 12;\n');
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });

  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  const project = core.projects.create({ repoPath: repo, name: 'shop' });
  const space = core.spaces.create({
    projectId: project.id,
    title: TITLE,
    branch: 'change-price',
    base: 'main',
  });
  database.db
    .update(spaces)
    .set({ worktreePath: worktree, status: 'ready' })
    .where(eq(spaces.id, space.id))
    .run();
  database.close();

  const started = await runDaemon({ home, log: createLogger({ level: 'silent' }), editorDefaultLook: false });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
});

test.afterAll(async () => {
  await daemon?.stop('asked');
  rmSync(home, { recursive: true, force: true });
});

test('lists a changed file in Source control', async () => {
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
  await win.getByRole('combobox', { name: 'Search or run a command' }).fill(TITLE);
  await win.getByRole('option').first().click();
  const frame = win.frameLocator(`iframe[title="Editor for ${TITLE}"]`);
  await expect(frame.locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });

  await win.getByRole('button', { name: 'Source control', exact: true }).click();
  const sidebar = frame.locator('.part.sidebar');
  // git's repository (titled by the worktree's folder) with the changed file under Changes.
  await expect(sidebar.getByRole('treeitem', { name: /price\.ts/ })).toBeVisible({ timeout: 30_000 });
  await expect(sidebar.getByRole('treeitem', { name: /^Changes/ })).toBeVisible();
  // One repository: the space's. The AI's changes are a view under it, not a second repository
  // with the same folder name.
  await expect(sidebar.locator('.scm-provider')).toHaveCount(0);
  await expect(sidebar.getByText('AI changes', { exact: true })).toBeVisible();
  await app.close();
});
