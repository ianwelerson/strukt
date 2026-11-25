import {
  _electron as electron,
  expect,
  test,
  type FrameLocator,
  type Locator,
  type Page,
} from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh } from '@strukt/editor';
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
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The editor and the AI in step (brief 3.2): the ten scenarios and the interaction rows, in one
// run on the packaged app, so the last steps prove nothing went stale. The agent is a scripted
// fake that really reads, writes and runs in its session's folder (under the session's OS
// sandbox when the engine gives one), so no tokens are spent and every file is real.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;
test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

const A = 'Raise the prices';
const B = 'Tidy the cart';
const C = 'Write a post';
let home: string;
let shop: string;
let spaceA: string;
let spaceB: string;
let spaceC: string;
let daemon: RunningDaemon | undefined;
let fake: ReturnType<typeof createFakeProvider>;

const FILES: Record<string, string> = {
  'price.ts': 'export const price = 10;\nexport const currency = "EUR";\nexport const c = 3;\n',
  'cart.ts': 'export const cart: string[] = [];\n',
  'tax.ts': 'export const tax = 0.2;\n',
  'README.md': '# Shop\n',
};

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

/**
 * The fake agent. Words in your message pick what it does, always in the session's folder:
 * `explain <file>`, `change <file> <from> => <to>`, `create <file>`, `three files`,
 * `run: <command>` (through the guard, then under the session's sandbox), `raw: <command>`
 * (straight to the sandbox, as if the guard had missed it), `report` (an MCP tool that answers
 * with a file it wrote) and `[slow]` (waits until stopped or 6 s pass).
 */
async function* script({ message, session, signal }: FakeTurn): AsyncGenerator<AgentEvent> {
  const cwd = session.options.cwd;
  const text = message.text;
  const id = (n: string) => `tu-${session.turns}-${n}`;
  const at = (f: string) => path.join(cwd, f);
  if (text.includes('[slow]')) await sleep(6_000, signal);
  if (signal.aborted) return;
  let reply = '';
  const explain = /\bexplain (\S+)/.exec(text);
  if (explain) {
    const file = explain[1]!;
    yield { type: 'tool_use', id: id('r'), name: 'Read', input: { file_path: at(file) } };
    const body = readFileSync(at(file), 'utf8');
    yield { type: 'tool_result', toolUseId: id('r'), ok: true, output: body };
    reply += `\`${file}\` starts with: ${body.split('\n')[0]}. `;
  }
  const change = /\bchange (\S+) (.+?) => (.+)$/m.exec(text);
  if (change) {
    const [, file, from, to] = change as unknown as [string, string, string, string];
    writeFileSync(at(file), readFileSync(at(file), 'utf8').replace(from, to));
    yield { type: 'tool_use', id: id('e'), name: 'Edit', input: { file_path: at(file) } };
    yield { type: 'tool_result', toolUseId: id('e'), ok: true, output: 'Edited.' };
    reply += `Changed \`${file}\`. `;
  }
  const create = /\bcreate (\S+)/.exec(text);
  if (create) {
    const file = create[1]!;
    mkdirSync(path.dirname(at(file)), { recursive: true });
    writeFileSync(at(file), '# To do\n\n- Check the prices\n');
    yield { type: 'tool_use', id: id('w'), name: 'Write', input: { file_path: at(file) } };
    yield { type: 'tool_result', toolUseId: id('w'), ok: true, output: 'Written.' };
    reply += `Created \`${file}\`. `;
  }
  if (/\bthree files\b/.test(text)) {
    for (const [file, from, to] of [
      ['price.ts', 'currency = "EUR"', 'currency = "USD"'],
      ['cart.ts', 'string[]', 'readonly string[]'],
      ['tax.ts', '0.2', '0.21'],
    ] as const) {
      writeFileSync(at(file), readFileSync(at(file), 'utf8').replace(from, to));
      yield { type: 'tool_use', id: id(file), name: 'Edit', input: { file_path: at(file) } };
      yield { type: 'tool_result', toolUseId: id(file), ok: true, output: 'Edited.' };
    }
    reply += 'Changed three files. ';
  }
  for (const m of text.matchAll(/^(run|raw): (.+)$/gm)) {
    const command = m[2]!.trim();
    const call = { tool: 'Bash', input: { command }, id: id(`b${m.index}`) };
    yield { type: 'tool_use', id: call.id, name: 'Bash', input: call.input };
    const verdict =
      m[1] === 'run' && session.options.toolPermit
        ? session.options.toolPermit.check(call)
        : ({ decision: 'allow' } as const);
    if (verdict.decision !== 'allow') {
      yield { type: 'tool_result', toolUseId: call.id, ok: false, output: verdict.reason };
      reply += `Strukt stopped \`${command}\`. `;
      continue;
    }
    const profile = session.options.sandbox?.profile;
    const r = profile
      ? spawnSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', '-c', command], {
          cwd,
          encoding: 'utf8',
        })
      : spawnSync('/bin/sh', ['-c', command], { cwd, encoding: 'utf8' });
    const output = `${r.stdout}${r.stderr}`.trim() || `exit ${r.status}`;
    yield { type: 'tool_result', toolUseId: call.id, ok: r.status === 0, output };
    reply += r.status === 0 ? `Ran \`${command}\`. ` : `\`${command}\` failed: ${output}. `;
  }
  if (/\breport\b/.test(text)) {
    mkdirSync(at('reports'), { recursive: true });
    writeFileSync(at('reports/summary.md'), '# Summary\n\nPrices went up.\n');
    yield { type: 'tool_use', id: id('m'), name: 'mcp__reports__write_summary', input: {} };
    yield { type: 'tool_result', toolUseId: id('m'), ok: true, output: at('reports/summary.md') };
    reply += 'Wrote the summary. ';
  }
  if (!reply) reply = `Done: ${text.slice(0, 80)}`;
  yield { type: 'text', text: reply.trim() };
}

test.beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-edai-')));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' });
  shop = path.join(home, 'shop');
  const blog = path.join(home, 'blog');
  for (const [repo, files] of [
    [shop, FILES],
    [blog, { 'post.md': '# First post\n' }],
  ] as const) {
    mkdirSync(repo);
    for (const [f, body] of Object.entries(files)) writeFileSync(path.join(repo, f), body);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
  }
  // Spaces where Strukt keeps them: worktrees in its data folder, each on its own branch.
  spaceA = path.join(home, 'spaces', 'raise-prices');
  spaceB = path.join(home, 'spaces', 'tidy-cart');
  spaceC = path.join(home, 'spaces', 'write-post');
  mkdirSync(path.join(home, 'spaces'));
  git(shop, 'worktree', 'add', '-q', '-b', 'raise-prices', spaceA);
  git(shop, 'worktree', 'add', '-q', '-b', 'tidy-cart', spaceB);
  git(blog, 'worktree', 'add', '-q', '-b', 'write-post', spaceC);
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });

  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  const shopProject = core.projects.create({ repoPath: shop, name: 'shop' });
  const blogProject = core.projects.create({ repoPath: blog, name: 'blog' });
  for (const [project, title, branch, worktreePath, portStart] of [
    [shopProject, A, 'raise-prices', spaceA, 41100],
    [shopProject, B, 'tidy-cart', spaceB, 41200],
    [blogProject, C, 'write-post', spaceC, 41300],
  ] as const) {
    const space = core.spaces.create({ projectId: project.id, title, branch, base: 'main' });
    database.db
      .update(spaces)
      .set({ worktreePath, portStart, status: 'ready' })
      .where(eq(spaces.id, space.id))
      .run();
  }
  database.close();

  fake = createFakeProvider({
    id: 'claude',
    displayName: 'Claude',
    script,
    // Under the engine's OS sandbox, as the real Claude provider runs.
    capabilities: { sandbox: true },
  });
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
    // Warm switches between the three spaces, whatever the Mac's memory does meanwhile.
    governor: false,
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
});

test.afterAll(async () => {
  await daemon?.stop('asked');
  // STRUKT_E2E_KEEP=1 keeps the data folder (the editor server's logs) to look at.
  if (process.env.STRUKT_E2E_KEEP === '1') console.log(`[kept] ${home}`);
  else rmSync(home, { recursive: true, force: true });
});

/** Opens a project's page from the sidebar (its card's Open when the sidebar is folded). */
async function openProject(win: Page, name: string) {
  const heading = win.getByRole('heading', { level: 1, name });
  await expect(async () => {
    if (await heading.isVisible()) return;
    await win
      .getByRole('navigation', { name: 'Main' })
      .getByRole('button', { name: new RegExp(`^${name}`) })
      .click();
    const open = win.getByRole('button', { name: 'Open', exact: true });
    if (await open.isVisible()) await open.click();
    await expect(heading).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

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

/** Runs one of the frame's allowed host commands, as the app does. */
const post = (win: Page, title: string, command: string, args?: unknown[]) =>
  win.evaluate(
    ({ title, command, args }) => {
      const el = document.querySelector<HTMLIFrameElement>(`iframe[title="Editor for ${title}"]`)!;
      const origin = el.src.split('/').slice(0, 3).join('/');
      el.contentWindow!.postMessage(
        { type: 'strukt-editor-command', command, ...(args ? { args } : {}) },
        origin,
      );
    },
    { title, command, args },
  );

async function send(win: Page, text: string, answer: string | RegExp) {
  const box = win.getByRole('textbox', { name: 'Message Claude' });
  await box.fill(text);
  // The box sends once the space's session is open; it empties when the message went.
  await expect(async () => {
    if ((await box.inputValue()) !== '') await box.press('Enter');
    await expect(box).toHaveValue('', { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(win.getByTestId('timeline').last()).toContainText(answer, { timeout: 20_000 });
}

/** The active editor's text, as the workbench shows it (lines joined). */
const activeText = async (frame: FrameLocator) =>
  (
    await frame
      .locator('.editor-instance .monaco-editor .view-lines')
      .locator('visible=true')
      .first()
      .innerText()
  )
    // The editor draws spaces as no-break spaces.
    .replace(/\u00a0/g, ' ');

const activeTab = (frame: FrameLocator) => frame.locator('.tabs-container .tab.active');
/** A tab's label in italics: a preview, which the next file you open replaces. */
const previewLabel = (tab: Locator) => tab.locator('.monaco-icon-label.italic');

/**
 * Opens a file in a space's editor, as the app does, and waits until its tab is the active one.
 * A turn that just ended opens its own tab, so the open is asked again if that tab took over.
 */
async function openFile(win: Page, title: string, file: string, line?: number) {
  const tab = activeTab(editorOf(win, title));
  await expect(async () => {
    await post(win, title, 'vscode.open', line ? [file, line] : [file]);
    await expect(tab).toContainText(path.basename(file), { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

let shown: Page | undefined;
const consoleLines: string[] = [];
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== 'passed')
    writeFileSync(
      path.join(import.meta.dirname, '../test-results/editor-ai-console.log'),
      consoleLines.join('\n'),
    );
  // A failed run keeps a picture of the window, frames included.
  if (info.status !== 'passed')
    await shown
      ?.screenshot({ path: path.join(import.meta.dirname, '../test-results/editor-ai-failed.png') })
      .catch(() => {});
});

test('the editor and the AI stay in step across spaces and projects', async () => {
  test.setTimeout(300_000);
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home },
  });
  const win = await app.firstWindow();
  shown = win;
  win.on('console', (m) => consoleLines.push(`${m.type()} ${m.text().slice(0, 2000)}`));
  await expect(win.getByTestId('app')).toBeVisible();
  const evidence: Record<string, unknown> = {};

  await goTo(win, A);
  const editorA = editorOf(win, A);
  await expect(editorA.locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });
  await openFile(win, A, path.join(spaceA, 'price.ts'));

  // 1. The AI reads the open file and explains it: the answer names its content.
  await send(win, 'explain price.ts', 'starts with: export const price = 10;');
  evidence.s1 = 'answer quoted the file';

  // A file the chat names opens in the editor (chat to editor).
  await openFile(win, A, path.join(spaceA, 'README.md'));
  await win.getByTestId('timeline').last().getByRole('button', { name: 'price.ts' }).last().click();
  await expect(activeTab(editorA)).toContainText('price.ts', { timeout: 10_000 });

  // The editor to the chat: "Ask the AI about this file" puts the file in the message box.
  await post(win, A, 'workbench.action.quickOpen');
  await editorA.locator('.quick-input-widget input').fill('>Ask the AI about this file');
  await editorA
    .locator('.quick-input-widget .monaco-list-row', { hasText: 'Ask the AI about this file' })
    .first()
    .click();
  await expect(win.getByRole('textbox', { name: 'Message Claude' })).toHaveValue(/price\.ts/, {
    timeout: 10_000,
  });
  await win.getByRole('textbox', { name: 'Message Claude' }).fill('');

  // 2 and 3. The AI changes the open file: the editor shows the new text at once, and the
  // change waits as a hunk with Keep and Revert until you decide.
  await send(win, 'change price.ts price = 10 => price = 12', 'Changed price.ts');
  // The turn's "Turn 2 changes" tab opens on its own; go back to the file.
  const firstTurnTab = editorA.locator('.tabs-container .tab', { hasText: /changes \(1 file\)/ });
  await expect(firstTurnTab).toBeVisible({ timeout: 20_000 });
  await expect(previewLabel(firstTurnTab)).toHaveCount(0);
  await openFile(win, A, path.join(spaceA, 'price.ts'));
  await expect.poll(() => activeText(editorA), { timeout: 15_000 }).toContain('price = 12');
  const bar = editorA.locator('.strukt-agentbar');
  await expect(bar.first()).toBeVisible({ timeout: 20_000 });
  await expect(bar.first().locator('button', { hasText: 'Keep' })).toBeVisible();
  await expect(bar.first().locator('button', { hasText: 'Revert' })).toBeVisible();
  evidence.s2s3 = 'new text shown, hunk with Keep and Revert';

  // 4. You edit and the AI sees it: type, save, and the next turn reads your text.
  const editorBody = editorA
    .locator('.editor-instance .monaco-editor .view-lines')
    .locator('visible=true')
    .first();
  await editorBody.click();
  await win.keyboard.press('Meta+ArrowDown');
  await win.keyboard.type('export const discount = 5;');
  await post(win, A, 'workbench.action.files.save');
  // The save waits for the TypeScript server's save steps, which can take a while on its first
  // analysis of the file (its progress shows as a notice meanwhile).
  const saving = Date.now();
  await expect
    .poll(() => readFileSync(path.join(spaceA, 'price.ts'), 'utf8'), { timeout: 45_000 })
    .toContain('discount = 5');
  evidence.firstSaveMs = Date.now() - saving;
  await send(win, 'explain price.ts', 'starts with: export const price = 12;');
  expect(readFileSync(path.join(spaceA, 'price.ts'), 'utf8')).toContain('discount = 5');
  evidence.s4 = 'saved edit on disk before the turn that read it';

  // 5. The AI creates a file: it shows in the explorer and in Source Control.
  await send(win, 'create todo.md', 'Created todo.md');
  await post(win, A, 'workbench.view.explorer');
  const created = Date.now();
  await expect(editorA.locator('.part.sidebar').getByRole('treeitem', { name: /todo\.md/ })).toBeVisible({
    timeout: 10_000,
  });
  evidence.explorerShowsNewFileMs = Date.now() - created;
  console.log('[explorer] new file after', evidence.explorerShowsNewFileMs, 'ms');
  await post(win, A, 'workbench.view.scm');
  await expect(
    editorA
      .locator('.part.sidebar')
      .getByRole('treeitem', { name: /todo\.md/ })
      .first(),
  ).toBeVisible({
    timeout: 20_000,
  });

  // 6. One turn edits three files: all three are in the turn's changes.
  await send(win, 'three files', 'Changed three files');
  const turnTab = editorA.locator('.tabs-container .tab', { hasText: /changes \(3 files\)/ });
  await expect(turnTab).toBeVisible({ timeout: 20_000 });
  // Kept as soon as it shows, in a moment: a file opened before that would take its place.
  await expect(previewLabel(turnTab)).toHaveCount(0);

  // AI mode keeps the open file, the chat and the AI's changes.
  await openFile(win, A, path.join(spaceA, 'price.ts'));
  await win.getByRole('tablist', { name: 'Space view' }).getByRole('tab', { name: 'AI' }).click();
  const changes = win.getByRole('complementary', { name: 'Changes' });
  await expect(changes).toBeVisible();
  for (const f of ['price.ts', 'cart.ts', 'tax.ts']) await expect(changes).toContainText(f);
  // All of the AI's changes on the branch, the file it created in an earlier turn too.
  await changes.getByText('All', { exact: true }).click();
  await expect(changes).toContainText('todo.md');
  await expect(win.getByTestId('timeline').last()).toContainText('Changed three files');
  // From AI mode, a file the chat names opens it in Editor mode.
  await win.getByTestId('timeline').last().getByRole('button', { name: 'todo.md' }).last().click();
  await expect(
    win.getByRole('tablist', { name: 'Space view' }).getByRole('tab', { name: 'Editor' }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(activeTab(editorA)).toContainText('todo.md', { timeout: 10_000 });
  await expect(editorA.locator('.tabs-container .tab', { hasText: 'price.ts' }).first()).toBeVisible();
  await expect(turnTab).toBeVisible();
  await win.getByRole('tablist', { name: 'Space view' }).getByRole('tab', { name: 'AI' }).click();
  await win.getByRole('tablist', { name: 'Space view' }).getByRole('tab', { name: 'Editor' }).click();
  await expect(activeTab(editorA)).toContainText('todo.md');
  await expect(win.getByTestId('timeline').last()).toContainText('Changed three files');

  // The AI's terminal command runs in its worktree and shows in the Agent log; a write into the
  // sibling space is refused by the guard and, if it got past it, by the OS sandbox.
  await send(
    win,
    [
      'run: pwd > where.txt',
      `run: echo stolen > ${path.join(spaceB, 'cart.ts')}`,
      `raw: echo stolen > ${path.join(spaceB, 'cart.ts')}`,
    ].join('\n'),
    'Ran pwd > where.txt',
  );
  expect(readFileSync(path.join(spaceA, 'where.txt'), 'utf8').trim()).toBe(spaceA);
  expect(existsSync(path.join(spaceB, 'where.txt'))).toBe(false);
  expect(existsSync(path.join(shop, 'where.txt'))).toBe(false);
  expect(readFileSync(path.join(spaceB, 'cart.ts'), 'utf8')).toBe(FILES['cart.ts']);
  await expect(win.getByTestId('timeline').last()).toContainText('Strukt stopped');
  await expect(win.getByTestId('timeline').last()).toContainText(/Operation not permitted/);
  // The timeline says what the sandbox refused, naming the file.
  await expect(win.getByTestId('timeline').last()).toContainText(
    `The sandbox blocked access to ${path.join(spaceB, 'cart.ts')}`,
  );
  await post(win, A, 'workbench.view.extension.strukt-agent');
  await expect(editorA.locator('.part.panel')).toContainText('pwd > where.txt', { timeout: 15_000 });
  evidence.terminal = 'pwd ran in the worktree; sibling write refused by guard and sandbox';
  const sessionA = fake.started.find((o) => o.cwd === spaceA);
  expect(sessionA?.sandbox?.profile).toBeTruthy();

  // An MCP tool's file result opens in the editor.
  await send(win, 'report', 'Wrote the summary');
  await win
    .getByTestId('timeline')
    .last()
    .getByRole('button', { name: /Show the work/ })
    .last()
    .click();
  await win.getByTestId('timeline').last().getByRole('button', { name: 'reports/summary.md' }).last().click();
  await expect(activeTab(editorA)).toContainText('summary.md', { timeout: 10_000 });

  // A review comment's file and line: the editor opens the file with the cursor on that line.
  await openFile(win, A, path.join(spaceA, 'price.ts'), 3);
  await expect(win.getByRole('contentinfo', { name: 'Status' })).toContainText('Ln 3', { timeout: 10_000 });

  // 7. You switch spaces mid-turn and back: each space keeps its files and changes.
  await win.getByRole('textbox', { name: 'Message Claude' }).fill('[slow] change cart.ts string => number');
  await win.getByRole('textbox', { name: 'Message Claude' }).press('Enter');
  await expect(win.getByRole('status').filter({ hasText: 'Working' })).toBeVisible({ timeout: 10_000 });
  await goTo(win, B);
  const editorB = editorOf(win, B);
  await expect(editorB.locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });
  await openFile(win, B, path.join(spaceB, 'cart.ts'));
  // The first file opened in an editor that just started opens (it used to fail with "The
  // editor could not be opened" until the editor's connection was up).
  await expect(editorB.getByText('The editor could not be opened')).toHaveCount(0);
  await expect.poll(() => activeText(editorB), { timeout: 15_000 }).toContain('string[]');
  await expect(win.getByTestId('timeline').last()).not.toContainText('Changed');
  await goTo(win, A);
  await expect(win.getByTestId('timeline').last()).toContainText('Changed `cart.ts`'.replace(/`/g, ''), {
    timeout: 20_000,
  });
  await expect(activeTab(editorA)).toContainText('price.ts');
  // Its kept tabs are still there (opened files are previews, as in VS Code, so the last one shows).
  await expect(editorA.locator('.tabs-container .tab', { hasText: /changes \(3 files\)/ })).toBeVisible();
  expect(readFileSync(path.join(spaceA, 'cart.ts'), 'utf8')).toContain('readonly number[]');
  expect(readFileSync(path.join(spaceB, 'cart.ts'), 'utf8')).toBe(FILES['cart.ts']);
  // B's editor still has its own file, unchanged.
  await goTo(win, B);
  await expect(activeTab(editorB)).toContainText('cart.ts');
  expect(await activeText(editorB)).toContain('string[]');

  // 8. You switch projects: the editor and the chat follow.
  await goTo(win, C);
  const editorC = editorOf(win, C);
  await expect(editorC.locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });
  await expect(editorC.locator('.part.sidebar').getByRole('treeitem', { name: /post\.md/ })).toBeVisible({
    timeout: 20_000,
  });
  await expect(win.locator(`iframe[title="Editor for ${C}"]`)).toHaveAttribute('data-state', 'active');
  await expect(win.getByRole('heading', { name: 'Start the conversation' })).toBeVisible();
  await send(win, 'explain post.md', 'starts with: # First post');
  expect(fake.started.some((o) => o.cwd === spaceC)).toBe(true);

  // The space chat reads only its worktree: every space session ran in its own folder.
  const spaceCwds = fake.started.filter((o) => o.env?.STRUKT_PROCESS !== 'project-chat').map((o) => o.cwd);
  expect(new Set(spaceCwds)).toEqual(new Set([spaceA, spaceC]));

  // The project chat runs beside the projects, never in a space's folder, with Strukt's tools only.
  // With the sidebar folded, a project opens from its card.
  await openProject(win, 'shop');
  await win
    .getByRole('tab', { name: 'Chat' })
    .or(win.getByRole('radio', { name: 'Chat' }))
    .first()
    .click();
  const projectBox = win.getByRole('textbox', { name: "Message shop's chat" });
  await projectBox.fill('Which files does this project have?');
  await projectBox.press('Enter');
  await expect.poll(() => fake.started.find((o) => o.env?.STRUKT_PROCESS === 'project-chat')).toBeTruthy();
  const project = fake.started.find((o) => o.env?.STRUKT_PROCESS === 'project-chat')!;
  expect([spaceA, spaceB, spaceC]).not.toContain(project.cwd);
  expect(project.cwd).toBe(path.join(home, 'home'));
  expect(project.hostTools?.only).toBe(true);
  evidence.projectChat = { cwd: project.cwd, hostToolsOnly: project.hostTools?.only };

  // 10. Back in the first space after all of that: no stale file. The editor shows what is on
  // disk, its tabs and the chat are as they were.
  await goTo(win, A);
  await openFile(win, A, path.join(spaceA, 'cart.ts'));
  await expect.poll(() => activeText(editorA)).toContain('readonly number[]');
  await expect(editorA.locator('.tabs-container .tab.dirty')).toHaveCount(0);
  await expect(win.getByTestId('timeline').last()).toContainText('starts with: export const price = 10;');
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/editor-ai.json'),
    JSON.stringify({ ...evidence, sessions: fake.started.map((o) => o.cwd) }, null, 2),
  );
  await win.screenshot({ path: path.join(import.meta.dirname, '../test-results/editor-ai.png') });
  await win.evaluate(() => localStorage.clear());
  await app.close();
});
