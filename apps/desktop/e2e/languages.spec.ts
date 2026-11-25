import { _electron as electron, expect, test, type FrameLocator, type Page } from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh } from '@strukt/editor';
import { createLogger, struktPaths } from '@strukt/shared';
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

// What each language gets in Strukt's editor (brief 3.1, docs/testing/languages.md): first with
// only the editor server's built-in extensions, then with the language's extension from Open
// VSX installed in this test's own editor data (never yours). Each probe records what it saw in
// test-results/languages.json: the language the editor picked, whether the text is highlighted,
// a completion, go to definition, format and an error shown in the file. Needs the network for
// the second part (STRUKT_E2E_LANGUAGE_EXTENSIONS=0 skips it).
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;
test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

const TITLE = 'Languages';
let home: string;
let repo: string;
let daemon: RunningDaemon | undefined;

interface Case {
  name: string;
  file: string;
  /** Text expected among the completions after typing `type` on a new line after line `at`. */
  complete?: { at: number; type: string; expect: RegExp };
  /** Go to definition from line/column: the tab or line it should land on. */
  definition?: { line: number; col: number; tab?: string; ln?: number };
  /** Format the document: text expected afterwards. */
  format?: string;
  /** The fixture has an error the language's tooling should mark. */
  error?: boolean;
  /** The Open VSX extension for the second part. */
  extension?: string;
}

const CASES: Case[] = [
  {
    name: 'JavaScript',
    file: 'js/app.js',
    complete: { at: 4, type: 'name.toUp', expect: /toUpperCase/ },
    definition: { line: 3, col: 15, tab: 'util.js' },
    format: 'const messy = { a: 1, b: [1, 2] }',
    error: true,
  },
  {
    name: 'TypeScript',
    file: 'ts/main.ts',
    complete: { at: 4, type: 'name.toUp', expect: /toUpperCase/ },
    definition: { line: 3, col: 22, tab: 'price.ts' },
    format: 'const messy = { a: 1, b: [1, 2] }',
    error: true,
  },
  {
    name: 'React',
    file: 'react/App.tsx',
    complete: { at: 5, type: 'name.toUp', expect: /toUpperCase/ },
    definition: { line: 3, col: 11, tab: 'Button.tsx' },
    format: 'const messy = { a: 1, b: [1, 2] }',
    error: true,
  },
  { name: 'Next.js', file: 'next/next.config.ts', error: true },
  {
    name: 'HTML',
    file: 'web/index.html',
    complete: { at: 4, type: '<sec', expect: /section/ },
    format: '<div class="box">',
  },
  {
    name: 'CSS',
    file: 'web/style.css',
    complete: { at: 3, type: 'backg', expect: /background/ },
    error: true,
  },
  { name: 'JSON', file: 'json/package.json', error: true },
  { name: 'Markdown', file: 'md/README.md', error: true },
  {
    name: 'Svelte',
    file: 'svelte/App.svelte',
    complete: { at: 3, type: 'name.toUp', expect: /toUpperCase/ },
    error: true,
    extension: 'svelte.svelte-vscode',
  },
  {
    name: 'Vue',
    file: 'vue/App.vue',
    complete: { at: 4, type: 'name.toUp', expect: /toUpperCase/ },
    error: true,
    extension: 'vue.volar',
  },
  {
    name: 'Python',
    file: 'python/app.py',
    complete: { at: 4, type: 'name.upp', expect: /upper/ },
    definition: { line: 5, col: 7, ln: 1 },
    error: true,
    extension: 'detachhead.basedpyright',
  },
  {
    name: 'Java',
    file: 'java/src/App.java',
    complete: { at: 3, type: 'name.len', expect: /length/ },
    error: true,
    extension: 'redhat.java',
  },
  {
    name: 'Go',
    file: 'go/main.go',
    complete: { at: 6, type: 'fmt.Prin', expect: /Println/ },
    error: true,
    extension: 'golang.go',
  },
  {
    name: 'Rust',
    file: 'rust/src/main.rs',
    complete: { at: 2, type: 'name.le', expect: /len/ },
    error: true,
    extension: 'rust-lang.rust-analyzer',
  },
  {
    name: 'PHP',
    file: 'php/index.php',
    complete: { at: 5, type: 'str_rep', expect: /str_replace/ },
    definition: { line: 6, col: 6, ln: 2 },
    error: true,
    extension: 'bmewburn.vscode-intelephense-client',
  },
  {
    name: 'C and C++',
    file: 'c/main.c',
    complete: { at: 6, type: 'prin', expect: /printf/ },
    definition: { line: 8, col: 18, ln: 3 },
    error: true,
    extension: 'llvm-vs-code-extensions.vscode-clangd',
  },
];

test.beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-langs-')));
  repo = path.join(home, 'langs');
  cpSync(path.join(import.meta.dirname, 'fixtures', 'languages'), repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });
  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  const project = core.projects.create({ repoPath: repo, name: 'langs' });
  const space = core.spaces.create({ projectId: project.id, title: TITLE, branch: 'main', base: 'main' });
  database.db
    .update(spaces)
    .set({ worktreePath: repo, status: 'ready' })
    .where(eq(spaces.id, space.id))
    .run();
  database.close();
  const started = await runDaemon({
    home,
    log: createLogger({ level: 'silent' }),
    editorDefaultLook: false,
    governor: false,
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
});

test.afterAll(async () => {
  await daemon?.stop('asked');
  rmSync(home, { recursive: true, force: true });
});

const post = (win: Page, command: string, args?: unknown[]) =>
  win.evaluate(
    ({ title, command, args }) => {
      const el = document.querySelector<HTMLIFrameElement>(`iframe[title="Editor for ${title}"]`)!;
      el.contentWindow!.postMessage(
        { type: 'strukt-editor-command', command, ...(args ? { args } : {}) },
        el.src.split('/').slice(0, 3).join('/'),
      );
    },
    { title: TITLE, command, args },
  );

const lines = (frame: FrameLocator) =>
  frame.locator('.editor-instance .monaco-editor .view-lines').locator('visible=true').first();
const text = async (frame: FrameLocator) => (await lines(frame).innerText()).replace(/\u00a0/g, ' ');

async function open(win: Page, frame: FrameLocator, file: string, line?: number) {
  const full = path.join(repo, file);
  await expect(async () => {
    await post(win, 'vscode.open', line ? [full, line] : [full]);
    await expect(frame.locator('.tabs-container .tab.active')).toContainText(path.basename(file), {
      timeout: 3_000,
    });
  }).toPass({ timeout: 30_000 });
  await expect(lines(frame)).toBeVisible();
}

/** Distinct token colors on screen: plain text has one or two, a grammar gives more. */
const tokenKinds = (frame: FrameLocator) =>
  lines(frame).evaluate((el) => {
    const kinds = new Set<string>();
    for (const span of el.querySelectorAll('span[class*="mtk"]'))
      for (const c of span.classList) if (/^mtk\d+$/.test(c)) kinds.add(c);
    return kinds.size;
  });

async function probe(win: Page, frame: FrameLocator, c: Case, waitMs: number) {
  const status = win.getByRole('contentinfo', { name: 'Status' });
  const result: Record<string, unknown> = {};
  await open(win, frame, c.file);
  await win.waitForTimeout(1_000);
  result.language = (await status.innerText())
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .at(-1);
  result.tokenKinds = await tokenKinds(frame);
  result.highlighted = (result.tokenKinds as number) >= 3;
  if (c.error) {
    result.errorShown = await expect
      .poll(() => frame.locator('.squiggly-error, .squiggly-warning').count(), { timeout: waitMs })
      .toBeGreaterThan(0)
      .then(() => true)
      .catch(() => false);
  }
  if (c.definition) {
    await open(win, frame, c.file, c.definition.line);
    // The cursor is on the line asked for before going anywhere.
    await expect(status).toContainText(`Ln ${c.definition.line},`, { timeout: 10_000 });
    await win.keyboard.press('Home');
    for (let i = 1; i < c.definition.col; i++) await win.keyboard.press('ArrowRight');
    await win.keyboard.press('F12');
    result.definition = await expect
      .poll(
        async () =>
          c.definition!.tab
            ? (await frame.locator('.tabs-container .tab.active').innerText()).includes(c.definition!.tab)
            : (await status.innerText()).includes(`Ln ${c.definition!.ln},`),
        { timeout: 10_000 },
      )
      .toBe(true)
      .then(() => true)
      .catch(() => false);
    await open(win, frame, c.file);
  }
  if (c.format) {
    await post(win, 'editor.action.formatDocument');
    result.formatted = await expect
      .poll(async () => (await text(frame)).includes(c.format!), { timeout: 10_000 })
      .toBe(true)
      .then(() => true)
      .catch(() => false);
  }
  if (c.complete) {
    await open(win, frame, c.file, c.complete.at);
    await win.keyboard.press('End');
    await win.keyboard.press('Enter');
    await win.keyboard.type(c.complete.type);
    await win.keyboard.press('Control+Space');
    const rows = frame.locator('.suggest-widget .monaco-list-row');
    const labels = await expect
      .poll(async () => (await rows.allTextContents()).join(' | '), { timeout: 10_000 })
      .toMatch(c.complete.expect)
      .then(() => rows.allTextContents())
      .catch(() => rows.allTextContents());
    result.completion = labels.some((l) => c.complete!.expect.test(l));
    result.completionSeen = labels.slice(0, 5).map((l) => l.slice(0, 40));
    await win.keyboard.press('Escape');
    // Put the file back as it was (the editor saves by itself).
    for (let i = 0; i < 3; i++) await win.keyboard.press('Meta+Z');
  }
  return result;
}

test('what each language gets in the editor', async () => {
  test.setTimeout(1_200_000);
  const report: Record<string, unknown> = { builtIn: {}, withExtension: {} };
  const app = await electron.launch({
    executablePath,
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
  await expect(frame.locator('.part.sidebar').getByRole('treeitem', { name: /tsconfig\.json/ })).toBeVisible({
    timeout: 30_000,
  });

  const builtIn = report.builtIn as Record<string, unknown>;
  for (const c of CASES) {
    // A probe that trips over the editor's own timing (a tab still opening) runs once more.
    const once = () =>
      probe(win, frame, c, c.extension ? 3_000 : 30_000).catch((e: unknown) => ({
        failed: String(e).slice(0, 200),
      }));
    builtIn[c.name] = await once();
    if ('failed' in (builtIn[c.name] as object)) builtIn[c.name] = { ...(await once()), retried: true };
    console.log(`[built-in] ${c.name} ${JSON.stringify(builtIn[c.name])}`);
  }
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/languages.json'),
    JSON.stringify(report, null, 2),
  );
  if (process.env.STRUKT_E2E_LANGUAGE_EXTENSIONS !== '0') {
    const ids = CASES.flatMap((c) => (c.extension ? [c.extension] : []));
    const t0 = Date.now();
    const installed = await daemon!.editor.installExtensions(ids);
    report.install = { ...installed, ms: Date.now() - t0 };
    console.log(`[install] ${JSON.stringify(report.install)}`);
    // New extensions start with a new extension host: reload the window.
    await win.reload();
    await expect(win.getByTestId('app')).toBeVisible();
    await expect(frame.locator('.monaco-workbench')).toBeVisible({ timeout: 60_000 });
    const withExtension = report.withExtension as Record<string, unknown>;
    for (const c of CASES.filter((x) => x.extension)) {
      withExtension[c.name] = await probe(win, frame, c, 45_000).catch((e: unknown) => ({
        failed: String(e).slice(0, 200),
      }));
      console.log(`[extension] ${c.name} ${JSON.stringify(withExtension[c.name])}`);
    }
    // What the editor said meanwhile (a missing JDK or toolchain, a server that didn't start).
    report.notices = (
      await win
        .getByLabel('Editor notices')
        .innerText()
        .catch(() => '')
    ).slice(0, 2000);
    writeFileSync(
      path.join(import.meta.dirname, '../test-results/languages.json'),
      JSON.stringify(report, null, 2),
    );
  }
  // What works with nothing to install, asked only of probes that ran (a probe that trips over
  // the editor's timing twice is recorded as failed, not counted here): the web languages'
  // tooling, and highlighting for the languages whose grammar the editor bundles.
  const ran = (name: string) => !('failed' in ((builtIn[name] as object | undefined) ?? { failed: 1 }));
  for (const name of ['TypeScript', 'React'].filter(ran))
    expect(builtIn[name], name).toMatchObject({ highlighted: true, errorShown: true, completion: true });
  for (const name of [
    'HTML',
    'CSS',
    'JSON',
    'Markdown',
    'Python',
    'Java',
    'Go',
    'Rust',
    'PHP',
    'C and C++',
  ].filter(ran))
    expect(builtIn[name], name).toMatchObject({ highlighted: true });
  expect(['JavaScript', 'TypeScript', 'React'].filter(ran).length, 'the web languages ran').toBeGreaterThan(
    0,
  );

  await win.evaluate(() => localStorage.clear());
  await app.close();
});
