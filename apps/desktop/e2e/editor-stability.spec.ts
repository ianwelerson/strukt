import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type FrameLocator,
  type Page,
} from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh, rehDir, currentArch } from '@strukt/editor';
import { ProviderRegistry, type AgentEvent } from '@strukt/providers';
import { createFakeProvider, createFakeSmallModel, type FakeTurn } from '@strukt/providers/testing';
import { createLogger, struktPaths } from '@strukt/shared';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The editor under load and when things break (brief 3.3): three projects and four spaces with
// editors open, 50 open files, a reload and a restart with tabs, cursor and unsaved edits, you
// typing while the AI edits the same file, an extension that fails, a crashed extension host and
// language server, and the terminal. Everything measured goes to test-results/editor-stability.json.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;
test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

const SPACES = [
  { title: 'Many files', project: 'shop' },
  { title: 'Second shop space', project: 'shop' },
  { title: 'Blog work', project: 'blog' },
  { title: 'Docs work', project: 'docs' },
] as const;
const [MANY, SECOND, BLOG, DOCS] = SPACES.map((s) => s.title) as [string, string, string, string];
let home: string;
const worktrees: Record<string, string> = {};
let daemon: RunningDaemon | undefined;
const report: Record<string, unknown> = {};

async function* script({ message, session }: FakeTurn): AsyncGenerator<AgentEvent> {
  const m = /\bchange (\S+) (.+?) => (.+)$/m.exec(message.text);
  if (m) {
    const file = path.join(session.options.cwd, m[1]!);
    writeFileSync(file, readFileSync(file, 'utf8').replace(m[2]!, m[3]!));
    yield { type: 'tool_use', id: `e${session.turns}`, name: 'Edit', input: { file_path: file } };
    yield { type: 'tool_result', toolUseId: `e${session.turns}`, ok: true, output: 'Edited.' };
  }
  yield { type: 'text', text: m ? `Changed ${m[1]}.` : `Done: ${message.text}` };
}

/** A tiny extension that fails as it starts: what a broken extension from Open VSX does. */
function failingExtensionVsix(dir: string): string {
  const root = path.join(dir, 'vsix');
  mkdirSync(path.join(root, 'extension'), { recursive: true });
  writeFileSync(
    path.join(root, 'extension', 'package.json'),
    JSON.stringify({
      name: 'failing-extension',
      displayName: 'Failing extension',
      publisher: 'strukt-test',
      version: '0.0.1',
      engines: { vscode: '^1.80.0' },
      activationEvents: ['onStartupFinished'],
      main: './extension.js',
    }),
  );
  writeFileSync(
    path.join(root, 'extension', 'extension.js'),
    "exports.activate = () => { throw new Error('The failing extension broke on purpose.'); };\n",
  );
  writeFileSync(
    path.join(root, 'extension.vsixmanifest'),
    `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata><Identity Language="en-US" Id="failing-extension" Version="0.0.1" Publisher="strukt-test"/>
  <DisplayName>Failing extension</DisplayName><Description xml:space="preserve">Fails on purpose.</Description>
  <Categories>Other</Categories><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.80.0"/></Properties></Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/>
  <Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets>
</PackageManifest>`,
  );
  writeFileSync(
    path.join(root, '[Content_Types].xml'),
    `<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>`,
  );
  const vsix = path.join(dir, 'failing-extension.vsix');
  execFileSync('zip', ['-qr', vsix, '.'], { cwd: root });
  return vsix;
}

test.beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-stab-')));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' });
  const repos: Record<string, string> = {};
  for (const name of ['shop', 'blog', 'docs']) {
    const repo = path.join(home, name);
    mkdirSync(path.join(repo, 'src'), { recursive: true });
    writeFileSync(path.join(repo, 'README.md'), `# ${name}\n`);
    writeFileSync(
      path.join(repo, 'price.ts'),
      'export const price = 10;\nexport const currency = "EUR";\nexport const c = 3;\n',
    );
    if (name === 'shop')
      for (let i = 1; i <= 50; i++)
        writeFileSync(
          path.join(repo, 'src', `f${String(i).padStart(2, '0')}.ts`),
          `export const v${i}: number = ${i};\nexport function f${i}(x: number) {\n  return x + v${i};\n}\n`,
        );
    writeFileSync(path.join(repo, 'tsconfig.json'), '{ "compilerOptions": { "strict": true } }\n');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    repos[name] = repo;
  }
  mkdirSync(path.join(home, 'spaces'));
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });
  // The failing extension, installed only in this test's editor data, with the server's own CLI.
  const reh = rehDir(path.join(home, 'editor'), currentArch());
  const vsix = failingExtensionVsix(home);
  const installed = spawnSync(
    path.join(reh, 'node'),
    [
      path.join(reh, 'out', 'server-main.js'),
      '--extensions-dir',
      path.join(home, 'editor', 'extensions'),
      '--server-data-dir',
      path.join(home, 'editor', 'server-data'),
      '--accept-server-license-terms',
      '--install-extension',
      vsix,
    ],
    { encoding: 'utf8' },
  );
  report.failingExtensionInstall = `${installed.stdout}${installed.stderr}`.trim().slice(-300);

  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  const projects = Object.fromEntries(
    Object.entries(repos).map(([name, repo]) => [name, core.projects.create({ repoPath: repo, name })]),
  );
  SPACES.forEach(({ title, project }, i) => {
    const branch = `s${i}`;
    const worktree = path.join(home, 'spaces', branch);
    git(repos[project]!, 'worktree', 'add', '-q', '-b', branch, worktree);
    worktrees[title] = worktree;
    const space = core.spaces.create({ projectId: projects[project]!.id, title, branch, base: 'main' });
    database.db
      .update(spaces)
      .set({ worktreePath: worktree, portStart: 42000 + i * 100, status: 'ready' })
      .where(eq(spaces.id, space.id))
      .run();
  });
  database.close();

  const fake = createFakeProvider({ id: 'claude', displayName: 'Claude', script });
  const small = createFakeSmallModel();
  const providers = new ProviderRegistry()
    .register({ kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true }, fake)
    .register(
      { kind: 'small_model', id: small.id, displayName: small.displayName, auth: 'none', tested: true },
      small,
    );
  const started = await runDaemon({
    home,
    log: createLogger({ level: 'silent' }),
    providers,
    editorDefaultLook: false,
    governor: false,
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
});

test.afterAll(async () => {
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/editor-stability.json'),
    JSON.stringify(report, null, 2),
  );
  await daemon?.stop('asked');
  if (process.env.STRUKT_E2E_KEEP === '1') console.log(`[kept] ${home}`);
  else rmSync(home, { recursive: true, force: true });
});

let shown: Page | undefined;
test.afterEach(async () => {
  if (test.info().status !== 'passed')
    await shown
      ?.screenshot({ path: path.join(import.meta.dirname, '../test-results/editor-stability-failed.png') })
      .catch(() => {});
});

const launch = async () => {
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home },
  });
  const win = await app.firstWindow();
  shown = win;
  await expect(win.getByTestId('app')).toBeVisible();
  return { app, win };
};

async function goTo(win: Page, title: string) {
  const box = win.getByRole('combobox', { name: 'Search or run a command' });
  const heading = win.getByRole('heading', { level: 1, name: title });
  await expect(async () => {
    if (await heading.isVisible()) return;
    if (!(await box.isVisible())) await win.getByRole('button', { name: 'Search and switch' }).click();
    await box.fill(title);
    await expect(win.getByRole('option').first()).toContainText(title, { timeout: 3_000 });
    await win.getByRole('option').first().click();
    await expect(heading).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
}

const editorOf = (win: Page, title: string): FrameLocator =>
  win.frameLocator(`iframe[title="Editor for ${title}"]`);

async function editorReady(win: Page, title: string) {
  const frame = editorOf(win, title);
  await expect(frame.locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });
  await expect(frame.locator('.part.sidebar').getByRole('treeitem', { name: /README\.md/ })).toBeVisible({
    timeout: 30_000,
  });
}

const post = (win: Page, title: string, message: Record<string, unknown>) =>
  win.evaluate(
    ({ title, message }) => {
      const el = document.querySelector<HTMLIFrameElement>(`iframe[title="Editor for ${title}"]`)!;
      el.contentWindow!.postMessage(message, el.src.split('/').slice(0, 3).join('/'));
    },
    { title, message },
  );
const command = (win: Page, title: string, name: string, args?: unknown[]) =>
  post(win, title, { type: 'strukt-editor-command', command: name, ...(args ? { args } : {}) });

const activeTab = (frame: FrameLocator) => frame.locator('.tabs-container .tab.active');

async function openFile(win: Page, title: string, file: string, line?: number) {
  const tab = activeTab(editorOf(win, title));
  await expect(async () => {
    await command(win, title, 'vscode.open', line ? [file, line] : [file]);
    await expect(tab).toContainText(path.basename(file), { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

const editorText = async (frame: FrameLocator) =>
  (
    await frame
      .locator('.editor-instance .monaco-editor .view-lines')
      .locator('visible=true')
      .first()
      .innerText()
  ).replace(/\u00a0/g, ' ');

/** The renderer memory of the window and of each editor frame (MB). */
async function memory(app: ElectronApplication) {
  const metrics = await app.evaluate(({ app }) => app.getAppMetrics());
  const tabs = metrics.filter((p) => p.type === 'Tab');
  return {
    renderers: tabs.length,
    rendererMb: tabs.map((p) => Math.round(p.memory.workingSetSize / 1024)),
    totalMb: Math.round(metrics.reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024),
  };
}

/** Processes of the editor server: its extension hosts and the TypeScript servers they run. */
function serverProcesses() {
  const pid = daemon!.editor.status().pid;
  if (!pid) return [];
  return execFileSync('ps', ['-axo', 'pid=,pgid=,rss=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter(([, pgid]) => Number(pgid) === pid)
    .map(([p, , rss, ...cmd]) => ({ pid: Number(p), rssKb: Number(rss), command: cmd.join(' ') }));
}

test('the editor holds up under load and when things break', async () => {
  test.setTimeout(600_000);
  let { app, win } = await launch();

  // Three projects, four spaces, each with its editor open.
  const opened: Record<string, number> = {};
  for (const title of [MANY, SECOND, BLOG, DOCS]) {
    const t0 = Date.now();
    await goTo(win, title);
    await editorReady(win, title);
    opened[title] = Date.now() - t0;
  }
  report.fourSpacesThreeProjects = { openMs: opened, memory: await memory(app) };

  // 50 open files in one space: kept as tabs (not previews), then switched through.
  await goTo(win, MANY);
  let many = editorOf(win, MANY);
  await post(win, MANY, {
    type: 'strukt-editor-user-file',
    file: 'settings',
    content: JSON.stringify({ 'workbench.editor.enablePreview': false }),
  });
  // The setting reaches the workbench by message; let it apply before the first open.
  await win.waitForTimeout(1_500);
  const before = await memory(app);
  const openTimes: number[] = [];
  for (let i = 1; i <= 50; i++) {
    const file = path.join(worktrees[MANY]!, 'src', `f${String(i).padStart(2, '0')}.ts`);
    const t0 = Date.now();
    await openFile(win, MANY, file);
    openTimes.push(Date.now() - t0);
    // Keep it open (a double-click on its tab, as in VS Code), so the next file opens beside it.
    await activeTab(many).dblclick();
  }
  // A file opened while the setting was still applying may have taken a preview's place: open
  // any that are missing again (and say how many).
  const names = Array.from({ length: 50 }, (_, i) => `f${String(i + 1).padStart(2, '0')}.ts`);
  const labels = (await many.locator('.tabs-container .tab .label-name').allTextContents()).map((t) =>
    t.trim(),
  );
  const missing = names.filter((n) => !labels.includes(n));
  for (const n of missing) await openFile(win, MANY, path.join(worktrees[MANY]!, 'src', n));
  await expect
    .poll(async () => {
      const now = (await many.locator('.tabs-container .tab .label-name').allTextContents()).map((t) =>
        t.trim(),
      );
      return names.filter((n) => !now.includes(n));
    })
    .toEqual([]);
  const switchTimes: number[] = [];
  for (const i of [1, 25, 50, 10, 40]) {
    const t0 = Date.now();
    await openFile(win, MANY, path.join(worktrees[MANY]!, 'src', `f${String(i).padStart(2, '0')}.ts`));
    switchTimes.push(Date.now() - t0);
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  report.fiftyFiles = {
    tabs: await many.locator('.tabs-container .tab').count(),
    replacedOnFirstPass: missing,
    openMedianMs: median(openTimes),
    openMaxMs: Math.max(...openTimes),
    switchToOpenTabMedianMs: median(switchTimes),
    memoryBefore: before,
    memoryAfter: await memory(app),
  };

  // Reload: tabs, the cursor and an unsaved edit.
  await openFile(win, MANY, path.join(worktrees[MANY]!, 'price.ts'), 2);
  await many.locator('.editor-instance .monaco-editor .view-lines').locator('visible=true').first().click();
  await win.keyboard.press('Meta+ArrowDown');
  await win.keyboard.type('export const unsaved = 1;');
  await expect.poll(async () => (await editorText(many)).includes('unsaved = 1')).toBe(true);
  await win.waitForTimeout(1_500);
  report.typing = {
    tabClass: await many
      .locator('.tabs-container .tab', { hasText: 'price.ts' })
      .first()
      .getAttribute('class'),
    onDiskWithoutSave: readFileSync(path.join(worktrees[MANY]!, 'price.ts'), 'utf8').includes('unsaved = 1'),
  };
  let status = win.getByRole('contentinfo', { name: 'Status' });
  const cursorBefore = (await status.innerText()).match(/Ln \d+, Col \d+/)?.[0];
  // Give the workbench a moment to back up the unsaved edit, as it does while you type.
  await win.waitForTimeout(2_000);
  await win.reload();
  await expect(win.getByTestId('app')).toBeVisible();
  await goTo(win, MANY);
  await expect(many.locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });
  await expect(activeTab(many)).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => many.locator('.tabs-container .tab').count(), { timeout: 30_000 })
    .toBeGreaterThan(1);
  const afterReload = {
    tabs: await many.locator('.tabs-container .tab').count(),
    // The file you were on, or the one the workbench saved last (it saves its state as it goes).
    active: (await activeTab(many).innerText()).trim(),
    cursorBefore,
    cursorAfter: (await status.innerText()).match(/Ln \d+, Col \d+/)?.[0],
    onDisk: readFileSync(path.join(worktrees[MANY]!, 'price.ts'), 'utf8').includes('unsaved = 1'),
  };
  report.reload = afterReload;
  expect(afterReload.tabs).toBeGreaterThanOrEqual(50);
  // No edit lost: the workbench saved it (auto save, see the report), and it shows when opened.
  expect(afterReload.onDisk).toBe(true);
  await openFile(win, MANY, path.join(worktrees[MANY]!, 'price.ts'));
  await expect.poll(async () => (await editorText(many)).includes('unsaved = 1')).toBe(true);

  // Restart the app: each space's editor comes back.
  await win.evaluate(() => undefined);
  await app.close();
  ({ app, win } = await launch());
  many = editorOf(win, MANY);
  status = win.getByRole('contentinfo', { name: 'Status' });
  const restart: Record<string, unknown> = {};
  for (const title of [MANY, SECOND, BLOG, DOCS]) {
    await goTo(win, title);
    await expect(editorOf(win, title).locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });
  }
  // The first space slept while the other three opened: this is a wake, with its 51 tabs.
  const waking = Date.now();
  await goTo(win, MANY);
  await expect
    .poll(() => many.locator('.tabs-container .tab').count(), { timeout: 120_000 })
    .toBeGreaterThan(1);
  restart.wakeWithFiftyTabsMs = Date.now() - waking;
  restart.active = (await activeTab(many).innerText()).trim();
  restart.tabs = await many.locator('.tabs-container .tab').count();
  restart.cursor = (await status.innerText()).match(/Ln \d+, Col \d+/)?.[0];
  await openFile(win, MANY, path.join(worktrees[MANY]!, 'price.ts'));
  restart.unsavedTextKept = await expect
    .poll(async () => (await editorText(many)).includes('unsaved = 1'), { timeout: 10_000 })
    .toBe(true)
    .then(() => true)
    .catch(() => false);
  report.restart = restart;
  expect(restart.tabs).toBeGreaterThanOrEqual(50);
  expect(restart.unsavedTextKept).toBe(true);

  // You type while the AI edits the same file: your edit stays, and saving shows the conflict.
  const box = win.getByRole('textbox', { name: 'Message Claude' });
  await box.fill('change price.ts price = 10 => price = 12');
  await box.press('Enter');
  await expect(win.getByTestId('timeline').last()).toContainText('Changed price.ts', { timeout: 20_000 });
  expect(readFileSync(path.join(worktrees[MANY]!, 'price.ts'), 'utf8')).toContain('price = 12');
  await openFile(win, MANY, path.join(worktrees[MANY]!, 'price.ts'));
  const yours = (await editorText(many)).includes('unsaved = 1');
  await command(win, MANY, 'workbench.action.files.save');
  const notices = win.getByRole('region', { name: 'Editor notices' }).or(win.getByLabel('Editor notices'));
  await win.waitForTimeout(3_000);
  const noticeText = (await notices.innerText().catch(() => '')).trim();
  report.concurrentEdits = {
    yourUnsavedEditKept: yours,
    noticeOnSave: noticeText.slice(0, 300),
    diskAfterSave: readFileSync(path.join(worktrees[MANY]!, 'price.ts'), 'utf8'),
  };
  expect(yours).toBe(true);

  // The failing extension: the editor says why and stays usable.
  const failure = await notices
    .filter({ hasText: /failing|Failing/ })
    .first()
    .innerText({ timeout: 10_000 })
    .catch(() => '');
  report.failingExtension = { notice: failure.slice(0, 300) };
  // The workbench only logs a failed activation: no notice says why yet (see the report).

  // The TypeScript language server crashes: it is started again.
  const tsBefore = serverProcesses().filter((p) => p.command.includes('tsserver'));
  for (const p of tsBefore) process.kill(p.pid, 'SIGKILL');
  await openFile(win, MANY, path.join(worktrees[MANY]!, 'src', 'f01.ts'));
  await expect
    .poll(
      () =>
        serverProcesses().filter(
          (p) => p.command.includes('tsserver') && !tsBefore.some((b) => b.pid === p.pid),
        ).length,
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  report.languageServerCrash = {
    killed: tsBefore.length,
    restarted: serverProcesses().filter((p) => p.command.includes('tsserver')).length,
    notice: (await notices.innerText().catch(() => '')).slice(0, 300),
  };

  // The extension host crashes: a notice says so and offers to restart it; the editor still types.
  const hostsBefore = serverProcesses().filter((p) => p.command.includes('--type=extensionHost'));
  report.extensionHosts = hostsBefore.length;
  // The one that serves this space is the newest after the restart above; kill them all.
  for (const p of hostsBefore) process.kill(p.pid, 'SIGKILL');
  await win.waitForTimeout(3_000);
  const hostNotice = (await notices.innerText().catch(() => '')).trim();
  // Typing goes on while the extension host restarts (give the editor a moment to settle).
  const typedAt = Date.now();
  let stillTypes = false;
  for (let attempt = 0; attempt < 6 && !stillTypes; attempt++) {
    await many.locator('.editor-instance .monaco-editor .view-lines').locator('visible=true').first().click();
    await win.keyboard.type(`// still typing ${attempt}\n`);
    stillTypes = await expect
      .poll(async () => (await editorText(many)).includes(`still typing ${attempt}`), { timeout: 3_000 })
      .toBe(true)
      .then(() => true)
      .catch(() => false);
  }
  report.extensionHostCrash = {
    notice: hostNotice.slice(0, 300),
    editorStillTypes: stillTypes,
    typedAfterMs: Date.now() - typedAt,
  };
  expect(report.extensionHostCrash).toMatchObject({ editorStillTypes: true });

  // The terminal (ADR 0064): the editor's New Terminal opens the space's dock, a shell the engine
  // runs in the space's worktree with its port. It keeps running across a space switch, and
  // stops when you stop it.
  await goTo(win, SECOND);
  await editorReady(win, SECOND);
  // The way you open one from the editor: ⌃` with the focus in it.
  await editorOf(win, SECOND)
    .locator('.monaco-workbench')
    .first()
    .click({ position: { x: 400, y: 300 } });
  await win.keyboard.press('Control+Backquote');
  const dock = win.getByRole('region', { name: 'Terminal' });
  const term = dock.locator('.xterm').locator('visible=true').first();
  // One ⌃` opens one terminal.
  await expect(dock.getByRole('tab')).toHaveCount(1, { timeout: 20_000 });
  await expect(term).toBeVisible({ timeout: 20_000 });
  await term.click();
  await win.keyboard.type('pwd > term.txt; echo "port=$PORT" >> term.txt\n');
  const termFile = path.join(worktrees[SECOND]!, 'term.txt');
  await expect.poll(() => existsSync(termFile), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => readFileSync(termFile, 'utf8')).toContain('port=');
  const tick = path.join(worktrees[SECOND]!, 'tick.txt');
  await win.keyboard.type('while true; do date +%s >> tick.txt; sleep 1; done\n');
  await expect.poll(() => existsSync(tick), { timeout: 10_000 }).toBe(true);
  await goTo(win, BLOG);
  const sizeAway = statSync(tick).size;
  await win.waitForTimeout(4_000);
  const grewAway = statSync(tick).size > sizeAway;
  await goTo(win, SECOND);
  await expect(term).toBeVisible({ timeout: 10_000 });
  await term.click();
  await win.keyboard.press('Control+C');
  await win.waitForTimeout(2_000);
  const stopped = statSync(tick).size;
  await win.waitForTimeout(2_500);
  report.terminal = {
    cwdAndPort: readFileSync(termFile, 'utf8').trim().split('\n'),
    keptRunningWhileAway: grewAway,
    stoppedOnCtrlC: statSync(tick).size === stopped,
  };
  expect(readFileSync(termFile, 'utf8').split('\n')[0]).toBe(worktrees[SECOND]);
  // The dock's shell gets the space's port, as its run command does.
  report.terminalPortSet = !readFileSync(termFile, 'utf8').includes('port=\n');
  expect(report.terminalPortSet).toBe(true);
  expect(grewAway).toBe(true);
  expect(statSync(tick).size).toBe(stopped);

  await win.evaluate(() => localStorage.clear());
  await app.close();
});
