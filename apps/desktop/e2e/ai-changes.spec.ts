import { _electron as electron, expect, test } from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh } from '@strukt/editor';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, createFakeSmallModel } from '@strukt/providers/testing';
import { createLogger, struktPaths } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The AI's changes in the real workbench (D5.5): the strukt-vscode extension lists them in
// source control and puts Keep / Revert / Ask why above the hunk; Revert removes only the
// AI's lines. The agent is the scripted fake, so no tokens are spent.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;
test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

let home: string;
let repo: string;
let daemon: RunningDaemon | undefined;
const ORIGINAL = ['export const a = 1;', 'export const price = 10;', 'export const c = 3;', ''].join('\n');

test.beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-ai-')));
  repo = path.join(home, 'repo');
  mkdirSync(repo);
  writeFileSync(path.join(repo, 'price.ts'), ORIGINAL);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: repo });
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });

  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  const project = core.projects.create({ repoPath: repo, name: 'shop' });
  core.projects.update({
    projectId: project.id,
    commands: { run: 'echo "shop dev on port $PORT"; sleep 60' },
  });
  const space = core.spaces.create({
    projectId: project.id,
    title: 'Fix the price',
    branch: 'main',
    base: 'main',
  });
  database.db
    .update(spaces)
    // Ready, so the engine doesn't set it up again. Ports outside the Mac's ephemeral range,
    // which the engine would move.
    .set({ worktreePath: repo, portStart: 41000, status: 'ready' })
    .where(eq(spaces.id, space.id))
    .run();
  database.close();

  const fake = createFakeProvider({
    id: 'claude',
    displayName: 'Claude',
    script: async function* () {
      const file = path.join(repo, 'price.ts');
      writeFileSync(file, readFileSync(file, 'utf8').replace('price = 10', 'price = 12'));
      yield { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: file } };
      yield { type: 'text', text: 'Raised the price.' };
    },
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
    // Offline: the built-in dark theme, no Open VSX install.
    editorDefaultLook: false,
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
});

test.afterAll(async () => {
  await daemon?.stop('asked');
  rmSync(home, { recursive: true, force: true });
});

test('lists the AI change in the editor and reverts only its hunk', async () => {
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
  await win.getByRole('combobox', { name: 'Search or run a command' }).fill('Fix the price');
  await win.getByRole('option').first().click();
  const frame = win.frameLocator('iframe[title="Editor for Fix the price"]');
  await expect(frame.locator('.monaco-workbench')).toBeVisible({ timeout: 30_000 });

  await win.getByRole('textbox', { name: 'Message Claude' }).fill('Raise the price');
  await win.keyboard.press('Enter');
  await expect(win.getByText('Raised the price.')).toBeVisible({ timeout: 20_000 });
  // The turn ended with a change: its "Turn 1 changes" tab opens by itself, as in the mock.
  await expect(frame.locator('.tab', { hasText: 'Turn 1 changes' })).toBeVisible({ timeout: 20_000 });
  // Kept open (not a preview), so the next file you open sits beside it.
  await expect(frame.locator('.tab', { hasText: 'Turn 1 changes' })).not.toHaveClass(/preview/);

  // Open the file and the source control view from the app, through the frame's allowlist.
  const post = (command: string, args?: unknown[]) =>
    win.evaluate(
      ({ command, args }) => {
        const el = document.querySelector<HTMLIFrameElement>('iframe[title="Editor for Fix the price"]')!;
        const origin = el.src.split('/').slice(0, 3).join('/');
        el.contentWindow!.postMessage(
          { type: 'strukt-editor-command', command, ...(args ? { args } : {}) },
          origin,
        );
      },
      { command, args },
    );
  await post('vscode.open', [path.join(repo, 'price.ts')]);
  await post('workbench.view.scm');
  // The turn's tab stays beside the file you opened.
  await expect(frame.locator('.tab', { hasText: 'Turn 1 changes' })).toBeVisible();

  // The turn's tab is the workbench's own (a multi-file diff editor), so it looks and sizes
  // exactly like the file's tab: same borders, colors, font and height in every state, and
  // the same width rules under each tab sizing setting, at a wide and a narrow window.
  const turnTab = frame.locator('.tabs-container .tab', { hasText: 'Turn 1 changes' });
  const fileTab = frame.locator('.tabs-container .tab', { hasText: 'price.ts', hasNotText: '(turn' });
  const look = (tab: typeof turnTab) =>
    tab.evaluate((el) => {
      const s = getComputedStyle(el);
      const after = getComputedStyle(el, '::after');
      return {
        sizing: [...el.classList].filter((c) => c.startsWith('sizing-')).join(' '),
        classes: [...el.classList]
          .filter((c) => !['active', 'selected', 'preview'].includes(c))
          .sort()
          .join(' '),
        height: el.getBoundingClientRect().height,
        width: Math.round(el.getBoundingClientRect().width),
        borderRight: `${s.borderRightWidth} ${s.borderRightStyle} ${s.borderRightColor}`,
        borderLeft: `${s.borderLeftWidth} ${s.borderLeftStyle} ${s.borderLeftColor}`,
        background: s.backgroundColor,
        color: s.color,
        font: `${s.fontSize} ${s.fontFamily}`,
        padding: `${s.paddingLeft} ${s.paddingRight}`,
        minWidth: s.minWidth,
        maxWidth: s.maxWidth,
        topBorder: after.content === 'none' ? '' : after.backgroundColor,
        close: !!el.querySelector('.tab-actions .action-label'),
        icon: !!el.querySelector('.monaco-icon-label'),
      };
    });
  const setSettings = (values: Record<string, unknown>) =>
    win.evaluate((content) => {
      const el = document.querySelector<HTMLIFrameElement>('iframe[title="Editor for Fix the price"]')!;
      const origin = el.src.split('/').slice(0, 3).join('/');
      el.contentWindow!.postMessage({ type: 'strukt-editor-user-file', file: 'settings', content }, origin);
    }, JSON.stringify(values));
  const without = <T extends Record<string, unknown>>(o: T, ...keys: string[]) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
  const compared: Record<string, unknown>[] = [];
  for (const [width, sizings] of [
    [1440, ['fit', 'shrink', 'fixed']],
    [1000, ['shrink', 'fixed']],
  ] as const) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 900), width);
    for (const sizing of sizings) {
      await setSettings({
        'workbench.editor.tabSizing': sizing,
        'workbench.editor.tabSizingFixedMaxWidth': 140,
      });
      await expect(turnTab).toHaveClass(new RegExp(`\\bsizing-${sizing}\\b`), { timeout: 10_000 });
      await expect(fileTab).toHaveClass(new RegExp(`\\bsizing-${sizing}\\b`));
      // Both inactive, then both active: each state looks the same on either tab.
      // (The pointer moves off the tabs and colors settle, so no hover or transition counts.)
      const select = async (tab: typeof turnTab) => {
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await frame.locator('.part.sidebar').hover({ position: { x: 20, y: 300 } });
        await win.waitForTimeout(400);
      };
      await select(fileTab);
      const turnInactive = await look(turnTab);
      const fileActive = await look(fileTab);
      await select(turnTab);
      const turnActive = await look(turnTab);
      const fileInactive = await look(fileTab);
      expect(without(turnInactive, 'width')).toEqual(without(fileInactive, 'width'));
      expect(without(turnActive, 'width')).toEqual(without(fileActive, 'width'));
      // Fixed tabs share one width; fit and shrink tabs size to their labels within the limits.
      if (sizing === 'fixed') expect(turnActive.width).toBe(fileInactive.width);
      // Strukt's row height (DESIGN.md: tabs 40), so the tab row lines up with the AI panel's tabs.
      expect(turnActive.height).toBe(40);
      compared.push({ width, sizing, turn: turnActive, file: fileActive });
    }
  }
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/editor-tabs.json'),
    JSON.stringify(compared, null, 2),
  );
  await frame.locator('.tabs-and-actions-container').screenshot({
    path: path.join(import.meta.dirname, '../test-results/editor-tabs.png'),
  });
  await setSettings({});
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1440, 900));
  await post('strukt.refresh');

  // Source control: git's repository, then the AI changes view below it with the AI's files
  // this turn. The view may start folded; open it.
  const aiView = frame.locator('.part.sidebar .pane-header', { hasText: /^AI changes/i });
  await expect(aiView).toBeVisible({ timeout: 20_000 });
  // The pane says whether it is open with its "expanded" class (the header's chevron follows it).
  // Opened with Enter: right after strukt.refresh the workbench is still laying out, and the first
  // click into it can land on a header that is being redrawn.
  const aiPane = aiView.locator('xpath=..');
  if (!/\bexpanded\b/.test((await aiPane.getAttribute('class')) ?? '')) {
    await aiView.focus();
    await aiView.press('Enter');
  }
  await expect(aiPane).toHaveClass(/\bexpanded\b/);
  await expect(frame.getByText('This turn (turn 1)')).toBeVisible({ timeout: 20_000 });
  // Double-click keeps the file's preview tab open, as in VS Code.
  await expect(fileTab.locator('.label-name').first()).toHaveCSS('font-style', 'italic');
  await fileTab.dblclick();
  await expect(fileTab.locator('.label-name').first()).toHaveCSS('font-style', 'normal');
  // A file there opens in the workbench's diff editor, a preview tab like git's.
  // git lists the same file under its own Changes, so take the row right under "This turn".
  const turnTop = (await frame
    .locator('.part.sidebar .monaco-list-row', { hasText: 'This turn (turn 1)' })
    .boundingBox())!.y;
  const priceRows = frame.locator('.part.sidebar .monaco-list-row', { hasText: 'price.ts' });
  const tops = await Promise.all(
    (await priceRows.all()).map(async (row) => (await row.boundingBox())?.y ?? -1),
  );
  const below = tops.map((y, i) => [y, i] as const).filter(([y]) => y > turnTop);
  await priceRows.nth(below.sort((a, b) => a[0] - b[0])[0]![1]).click();
  const diffTab = frame.locator('.tabs-container .tab', { hasText: 'price.ts (turn 1)' });
  await expect(diffTab).toBeVisible({ timeout: 15_000 });
  await expect(diffTab).toHaveAttribute('aria-label', /, preview$/);
  await expect(diffTab.locator('.label-name').first()).toHaveCSS('font-style', 'italic');
  await expect(frame.locator('.monaco-diff-editor')).toBeVisible();
  await fileTab.click();
  // The mock's bar between the lines, above the hunk, with what the AI removed below it.
  const bar = frame.locator('.strukt-agentbar');
  // The turn's one line from what the agent said, and the bar across the editor's width.
  await expect(bar).toContainText('Claude changed this in turn 1: raised the price', { timeout: 20_000 });
  const widths = await frame.locator('.strukt-agentbar').evaluate((el) => {
    const lines = el.closest('.monaco-editor')!.querySelector('.view-lines')!.getBoundingClientRect();
    return { bar: el.getBoundingClientRect().width, lines: lines.width };
  });
  expect(widths.bar).toBeGreaterThan(widths.lines * 0.9);
  await expect(frame.locator('.strukt-removed')).toContainText('export const price = 10;');
  // The explorer as in the mock: Open editors, the folder, (Linked packages,) Outline, Timeline.
  await post('workbench.view.explorer');
  const headers = frame.locator('.part.sidebar .pane-header h3.title');
  await expect(headers.first()).toHaveText(/open editors/i, { timeout: 15_000 });
  const titles = (await headers.allTextContents()).map((t) => t.toLowerCase());
  expect(titles.indexOf('open editors')).toBeLessThan(titles.indexOf('repo'));
  expect(titles.indexOf('repo')).toBeLessThan(titles.indexOf('outline'));
  // This repo uses no workspace packages, so Linked packages stays out of the way.
  expect(titles).not.toContain('linked packages');

  // The panel's tabs: Problems, Run, Agent log; no Terminal, Output, Debug Console or Ports.
  await post('workbench.view.extension.strukt-run');
  const tabs = frame.locator('.part.panel .composite-bar .action-label');
  await expect(tabs.filter({ hasText: /^run$/i })).toBeVisible({ timeout: 15_000 });
  const tabNames = (await tabs.allTextContents()).map((t) => t.trim().toLowerCase()).filter(Boolean);
  // No Terminal tab: terminals open in the space's terminal dock (ADR 0064).
  expect(tabNames).toEqual(['problems', 'run', 'agent log']);
  // Run starts the project's run command in the space, with its port.
  await frame.locator('.part.panel').getByRole('button', { name: 'Run' }).click();
  await expect(frame.locator('.part.panel')).toContainText('shop dev on port 41000', { timeout: 15_000 });
  await expect(frame.locator('.part.panel')).toContainText('on :41000, running');
  await win.screenshot({ path: path.join(import.meta.dirname, '../test-results/ai-changes.png') });
  await frame.locator('.part.panel').getByRole('button', { name: /^Stop/ }).click();
  await expect(frame.locator('.part.panel')).toContainText('Stopped.', { timeout: 15_000 });

  // View zones are hidden from the accessibility tree, so find the button by its text.
  await bar.locator('button', { hasText: 'Revert' }).click();
  await expect
    .poll(() => readFileSync(path.join(repo, 'price.ts'), 'utf8'), { timeout: 15_000 })
    .toBe(ORIGINAL);
  await expect(bar).toHaveCount(0, { timeout: 15_000 });
  // Strukt's status bar shows the editor's cursor and language.
  await expect(win.getByRole('contentinfo', { name: 'Status' })).toContainText('TypeScript');

  // An Ask tab (this space has a turn to ask about) brings the agent's tab row back: its tab is
  // drawn like the workbench's open tab, with the same height, colors, font, border and a close.
  await win.getByRole('button', { name: 'New Ask tab' }).click();
  const agentRow = win.locator('[role="tablist"][aria-label="Agents"]');
  await expect(agentRow).toBeVisible({ timeout: 15_000 });
  const tabLook = (el: HTMLElement) => {
    const s = getComputedStyle(el);
    return {
      height: Math.round(el.getBoundingClientRect().height),
      color: s.color,
      fontSize: s.fontSize,
      borderRight: `${s.borderRightWidth} ${s.borderRightStyle}`,
      close: !!el.querySelector('button, .tab-actions .action-label'),
    };
  };
  const agentTab = await agentRow.locator('[role="tab"][aria-selected="true"]').first().evaluate(tabLook);
  const workbenchTab = await frame
    .locator('.part.editor .tabs-container .tab.active')
    .first()
    .evaluate(tabLook);
  expect(agentTab).toEqual(workbenchTab);

  await win.evaluate(() => localStorage.clear());
  await app.close();
});
