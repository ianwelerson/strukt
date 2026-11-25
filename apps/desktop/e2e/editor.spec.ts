import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh } from '@strukt/editor';
import { createLogger, struktPaths } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Opens spaces' editors in the packaged app against the real pinned REH: the theme bridge, the
// token handoff, the warm pool (switch, sleep, wake) and what sleeping frees. Needs the REH
// tarball (STRUKT_E2E_REH_ARCHIVE) so the test never downloads 85 MB.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;

test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

const TITLES = ['Edit the readme', 'Second space', 'Third space', 'Fourth space'];
let home: string;
let daemon: RunningDaemon | undefined;

test.beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-editor-')));
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });
  const paths = struktPaths(home);
  const database = openDatabase({ file: paths.db });
  const core = createCore(database);
  TITLES.forEach((title, i) => {
    const repo = path.join(home, `repo-${i}`);
    mkdirSync(repo);
    writeFileSync(path.join(repo, 'README.md'), `# Hello from space ${i}\n`);
    writeFileSync(path.join(repo, 'index.ts'), 'export const answer: number = 42;\n');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    const project = core.projects.create({ repoPath: repo, name: `repo-${i}` });
    const space = core.spaces.create({ projectId: project.id, title, branch: 'main', base: 'main' });
    database.db
      .update(spaces)
      .set({ worktreePath: repo, status: 'ready' })
      .where(eq(spaces.id, space.id))
      .run();
  });
  database.close();

  const started = await runDaemon({
    home,
    log: createLogger({ level: 'silent' }),
    // Offline: the built-in dark theme (checked below), no Open VSX install.
    editorDefaultLook: false,
    // This measures the warm pool itself; on a busy Mac the live governor would sleep the
    // warm frames (memory tight) and there would be nothing to switch to.
    governor: false,
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
});

test.afterAll(async () => {
  await daemon?.stop('asked');
  rmSync(home, { recursive: true, force: true });
});

async function goTo(win: Page, title: string) {
  // Keys typed in an editor go to the workbench (⌘K is its chord), so use the title bar.
  const box = win.getByRole('combobox', { name: 'Search or run a command' });
  const heading = win.getByRole('heading', { level: 1, name: title });
  // A busy frame (one waking up) can swallow the first click; try the switcher again.
  await expect(async () => {
    if (await heading.isVisible()) return;
    if (!(await box.isVisible())) await win.getByRole('button', { name: 'Search and switch' }).click();
    await box.fill(title);
    await expect(win.getByRole('option').first()).toContainText(title, { timeout: 3_000 });
    await win.getByRole('option').first().click();
    await expect(heading).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
}

async function workbenchReady(win: Page, title: string) {
  const frame = win.frameLocator(`iframe[title="Editor for ${title}"]`);
  await expect(frame.locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByRole('treeitem', { name: /README\.md/ })).toBeVisible({ timeout: 30_000 });
  await expect(win.locator(`iframe[title="Editor for ${title}"]`)).toHaveAttribute('data-state', 'active');
}

interface Timing {
  spaceId: string;
  kind: string;
  ms: number;
}
const timings = async (win: Page): Promise<Timing[]> =>
  JSON.parse((await win.getByTestId('editor-frames').getAttribute('data-timings')) ?? '[]') as Timing[];

/** The REH's extension hosts and their physical memory (RSS, KB), from its process group. */
function extensionHosts(): { count: number; rssKb: number } {
  const pid = daemon!.editor.status().pid;
  if (!pid) return { count: 0, rssKb: 0 };
  const rows = execFileSync('ps', ['-axo', 'pgid=,rss=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter(([pgid]) => Number(pgid) === pid);
  // An extension host and its helpers run `server-main.js`'s bootstrap-fork with this type.
  const hosts = rows.filter((r) => r.slice(2).join(' ').includes('--type=extensionHost'));
  return { count: hosts.length, rssKb: rows.reduce((n, r) => n + Number(r[1] ?? 0), 0) };
}

test('keeps three editors warm, sleeps the oldest and wakes it', async () => {
  test.setTimeout(240_000);
  const app = await electron.launch({
    executablePath,
    // Its own Electron profile, so a Strukt you have open doesn't hold the single-instance lock.
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home },
  });
  const win = await app.firstWindow();
  const logs: string[] = [];
  win.on('console', (m) => logs.push(m.text()));
  await expect(win.getByTestId('app')).toBeVisible();

  await goTo(win, TITLES[0]!);
  const first = win.locator(`iframe[title="Editor for ${TITLES[0]}"]`);
  await expect(first).toBeAttached({ timeout: 30_000 });
  // Nothing secret in the frame's URL or attribute: the token is posted to the frame's origin.
  const src = await first.getAttribute('src');
  // The origin is the space id in base32, so no two spaces can share one (or its storage).
  expect(src).toMatch(/^strukt-editor:\/\/[a-z2-7]+(\.[a-z2-7]+)*\/index\.html#spaceId=spc_[A-Za-z0-9]+$/);
  expect(src).not.toContain('connectionToken');
  await workbenchReady(win, TITLES[0]!);
  // Strukt's layout (D4.6): its own activity bar drives the workbench, whose activity bar,
  // status bar and title bar are hidden.
  const workbench = win.frameLocator(`iframe[title="Editor for ${TITLES[0]}"]`);
  await expect(workbench.locator('.part.activitybar')).toBeHidden();
  await expect(workbench.locator('.part.statusbar')).toBeHidden();
  await expect(workbench.locator('.part.titlebar')).toBeHidden();
  await win.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(workbench.locator('.part.sidebar')).toContainText(/search/i);
  await expect(win.getByRole('button', { name: 'Search', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await win.getByRole('button', { name: 'Explorer', exact: true }).click();
  await expect(win.getByRole('button', { name: 'Explorer', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // The theme bridge: the app takes the workbench theme's colors (Default Dark Modern).
  await expect
    .poll(() => win.evaluate(() => document.documentElement.style.getPropertyValue('--bg')))
    .toBe('#1f1f1f');
  // The built-in strukt-vscode extension runs in the frame.
  await expect.poll(() => logs.some((l) => l.includes('strukt-vscode started'))).toBe(true);
  expect(logs.filter((l) => l.includes('strukt-vscode did not start'))).toEqual([]);
  const frameHref = await win
    .frames()
    .find((f) => f.url().startsWith('strukt-editor://'))
    ?.evaluate(() => window.location.href);
  expect(frameHref).not.toContain('connectionToken');

  await goTo(win, TITLES[1]!);
  await workbenchReady(win, TITLES[1]!);
  await goTo(win, TITLES[2]!);
  await workbenchReady(win, TITLES[2]!);
  // Let the extension hosts come up before measuring.
  await win.waitForTimeout(8_000);
  const warm = extensionHosts();
  const metricsWarm = await app.evaluate(({ app }) => app.getAppMetrics());

  // Warm switches: the same frames, no reload.
  for (let i = 0; i < 6; i++) {
    await goTo(win, TITLES[i % 3]!);
    await expect(win.locator(`iframe[title="Editor for ${TITLES[i % 3]}"]`)).toHaveAttribute(
      'data-state',
      'active',
    );
  }
  await expect
    .poll(async () => (await timings(win)).filter((t) => t.kind === 'switch').length)
    .toBeGreaterThan(3);

  // A fourth space: the least recent one (the first, after the switches above) goes to sleep.
  const tabsBefore = await app.evaluate(({ app }) => app.getAppMetrics());
  await goTo(win, TITLES[3]!);
  await workbenchReady(win, TITLES[3]!);
  const inGrace = extensionHosts();
  await expect(win.locator('iframe[title^="Editor for"]')).toHaveCount(3);
  const asleep = TITLES[0]!;
  await expect(win.locator(`iframe[title="Editor for ${asleep}"]`)).toHaveCount(0);

  // The sleeping frame's extension host exits after the server's reconnection grace (30 s).
  await win.waitForTimeout(40_000);
  const after = extensionHosts();
  const metricsAfter = await app.evaluate(({ app }) => app.getAppMetrics());

  // Wake it.
  await goTo(win, asleep);
  await expect(win.getByRole('status')).toContainText('Waking language servers…');
  await workbenchReady(win, asleep);

  const all = await timings(win);
  const switches = all.filter((t) => t.kind === 'switch').map((t) => t.ms);
  const wake = all.find((t) => t.kind === 'wake');
  const renderers = (m: typeof metricsWarm) => m.filter((p) => p.type === 'Tab');
  const sum = (m: typeof metricsWarm) => renderers(m).reduce((n, p) => n + p.memory.workingSetSize, 0);
  // The renderer that went away with the sleeping frame.
  const gone = renderers(tabsBefore).filter((p) => !renderers(metricsAfter).some((q) => q.pid === p.pid));
  const report = {
    switchesMs: switches,
    wakeMs: wake?.ms,
    starts: all.filter((t) => t.kind === 'start').map((t) => t.ms),
    extensionHosts: { threeWarm: warm, justAfterSleep: inGrace, afterGrace: after },
    freedKb: {
      extensionHost: inGrace.rssKb - after.rssKb,
      renderer: gone.reduce((n, p) => n + p.memory.workingSetSize, 0),
    },
    renderers: {
      before: { count: renderers(metricsWarm).length, workingSetKb: sum(metricsWarm) },
      after: { count: renderers(metricsAfter).length, workingSetKb: sum(metricsAfter) },
    },
  };
  console.log(`[editor-pool] ${JSON.stringify(report)}`);
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/editor-pool.json'),
    JSON.stringify(report, null, 2),
  );
  expect(Math.max(...switches)).toBeLessThan(150);
  expect(wake?.ms).toBeLessThan(5_000);
  // Sleeping freed the frame's renderer and, after the grace time, its extension host.
  expect(gone.length).toBe(1);
  expect(after.count).toBe(warm.count);

  await win.screenshot({ path: path.join(import.meta.dirname, '../test-results/editor.png') });
  // The app saves the open view; leave it on Home so the next launch starts fresh.
  await win.evaluate(() => localStorage.clear());
  await win.reload();
  await expect(win.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  await app.close();
});
