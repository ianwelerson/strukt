import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh } from '@strukt/editor';
import { createLogger, struktPaths } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The space's dividers, checked on screen (the mock's borders between Strukt's activity bar,
// the explorer, the editor and its tabs, the panel, the AI panel, the header and the status
// bar): each boundary is sampled in a capture of the window and must be the app's line color,
// one pixel wide, with no second line beside it. Online, the editor runs the default look,
// One Dark Pro Night Flat, a flat theme whose own borders match its background; offline, the
// built-in dark theme. Then the AI panel's tab is compared with the workbench's open tab.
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
let online = false;

test.beforeAll(async () => {
  online = await fetch('https://open-vsx.org/api/zhuangtongfa/material-theme', {
    signal: AbortSignal.timeout(5_000),
  })
    .then((r) => r.ok)
    .catch(() => false);
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-borders-')));
  repo = path.join(home, 'repo');
  mkdirSync(repo);
  writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(repo, 'b.ts'), 'export const b = 2;\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });
  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  const project = core.projects.create({ repoPath: repo, name: 'repo' });
  const space = core.spaces.create({ projectId: project.id, title: 'Borders', branch: 'main', base: 'main' });
  database.db
    .update(spaces)
    .set({ worktreePath: repo, status: 'ready' })
    .where(eq(spaces.id, space.id))
    .run();
  database.close();
  const started = await runDaemon({
    home,
    log: createLogger({ level: 'silent' }),
    editorDefaultLook: online,
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
});

test.afterAll(async () => {
  await daemon?.stop('asked');
  if (home) rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

interface Capture {
  width: number;
  scale: number;
  data: Buffer;
}

/** The window as drawn, in device pixels (BGRA). */
async function capture(app: ElectronApplication): Promise<Capture> {
  const shot = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const image = await win.webContents.capturePage();
    const [cssWidth, cssHeight] = win.getContentSize();
    return { cssWidth: cssWidth!, cssHeight: cssHeight!, data: image.toBitmap().toString('base64') };
  });
  const data = Buffer.from(shot.data, 'base64');
  // The bitmap is in device pixels; its rows are as wide as the window times the scale.
  const scale = Math.round(Math.sqrt(data.length / 4 / (shot.cssWidth * shot.cssHeight)));
  return { width: shot.cssWidth * scale, scale, data };
}

const hex = (c: Capture, x: number, y: number) => {
  // The middle device pixel of CSS pixel (x, y).
  const px = Math.floor(x) * c.scale + (c.scale >> 1);
  const py = Math.floor(y) * c.scale + (c.scale >> 1);
  const i = (py * c.width + px) * 4;
  return [c.data[i + 2]!, c.data[i + 1]!, c.data[i]!];
};
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= 4);

interface Edge {
  name: string;
  /** A horizontal line at y from x0 to x1, or a vertical one at x from y0 to y1 (CSS px). */
  at: number;
  from: number;
  to: number;
  vertical: boolean;
  /** Between two tabs the neighbours can be near the line color; only the line is checked. */
  between?: boolean;
}

/**
 * Share of samples along each edge in the line color, and on the pixel just outside on either
 * side (a doubled border shows there).
 */
function measureEdge(c: Capture, line: number[], e: Edge) {
  let on = 0;
  let before = 0;
  let after = 0;
  let seen = 0;
  let n = 0;
  // Visible: the line stands out from what is beside it (a flat theme's border does not).
  const apart = (p: number[]) => p.reduce((sum, v, i) => sum + Math.abs(v - line[i]!), 0) >= 12;
  for (let t = e.from + 2; t < e.to - 2; t += 3) {
    const [x, y] = e.vertical ? [e.at, t] : [t, e.at];
    const [bx, by] = e.vertical ? [e.at - 1, t] : [t, e.at - 1];
    const [ax, ay] = e.vertical ? [e.at + 1, t] : [t, e.at + 1];
    n++;
    if (near(hex(c, x, y), line)) on++;
    if (near(hex(c, bx, by), line)) before++;
    if (near(hex(c, ax, ay), line)) after++;
    const sides = [apart(hex(c, bx, by)), apart(hex(c, ax, ay))];
    if (e.between ? sides.some(Boolean) : sides.every(Boolean)) seen++;
  }
  return { name: e.name, on: on / n, before: before / n, after: after / n, seen: seen / n };
}

async function box(page: Page, selector: string) {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`not on screen: ${selector}`);
  return b;
}

test('draws every divider of the space once, in the line color, and the AI tab like an editor tab', async () => {
  test.setTimeout(240_000);
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home },
  });
  const win = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1440, 900));
  await expect(win.getByTestId('app')).toBeVisible();
  await win.getByRole('button', { name: 'Search and switch' }).click();
  await win.getByRole('combobox', { name: 'Search or run a command' }).fill('Borders');
  await win.getByRole('option').first().click();
  const title = 'Editor for Borders';
  const frame = win.frameLocator(`iframe[title="${title}"]`);
  await expect(frame.locator('.monaco-workbench')).toBeVisible({ timeout: 120_000 });
  if (online)
    await expect
      .poll(() => win.evaluate(() => document.documentElement.style.getPropertyValue('--bg')), {
        timeout: 60_000,
      })
      .toBe('#16191d');
  const post = (command: string, args?: unknown[]) =>
    win.evaluate(
      ({ command, args, title }) => {
        const el = document.querySelector<HTMLIFrameElement>(`iframe[title="${title}"]`)!;
        const origin = el.src.split('/').slice(0, 3).join('/');
        el.contentWindow!.postMessage(
          { type: 'strukt-editor-command', command, ...(args ? { args } : {}) },
          origin,
        );
      },
      { command, args, title },
    );
  await post('workbench.view.explorer');
  // Two kept tabs (a file opens as a preview, which the next one would replace).
  const tabs = frame.locator('.tabs-container .tab');
  await post('vscode.open', [path.join(repo, 'a.ts')]);
  await expect(tabs).toHaveCount(1, { timeout: 20_000 });
  await tabs.first().dblclick();
  await post('vscode.open', [path.join(repo, 'b.ts')]);
  await expect(tabs).toHaveCount(2, { timeout: 20_000 });
  await tabs.last().dblclick();
  await post('workbench.view.extension.strukt-run');
  await expect(frame.locator('.part.panel')).toBeVisible({ timeout: 15_000 });
  // Out of the way: no hover, colors settled.
  await win.mouse.move(700, 600);
  await win.waitForTimeout(1500);

  const line = rgb(
    await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--line').trim()),
  );
  // Window v3: the space's row is the last line above the editor.
  const header = await box(win, '[data-testid="space-row"]');
  const actbar = await box(win, 'nav[aria-label="Space views"]');
  const status = await box(win, 'footer[aria-label="Status"]');
  const agentTabs = await box(win, '[role="tablist"][aria-label="Agents"]');
  const agentTab = await box(win, '[role="tablist"][aria-label="Agents"] [role="tab"]');
  const iframe = await box(win, `iframe[title="${title}"]`);
  const fb = async (selector: string) => {
    const b = await frame.locator(selector).first().boundingBox();
    if (!b) throw new Error(`not on screen: ${selector}`);
    return b;
  };
  const sidebar = await fb('.part.sidebar');
  const tabRow = await fb('.part.editor .tabs-and-actions-container');
  const firstTab = await fb('.part.editor .tabs-container .tab');
  const lastTab = (await frame.locator('.part.editor .tabs-container .tab').last().boundingBox())!;
  const panel = await fb('.part.panel');
  const editorRight = iframe.x + iframe.width;
  const edges: Edge[] = [
    {
      name: 'header bottom',
      at: header.y + header.height - 1,
      from: iframe.x,
      to: agentTabs.x + agentTabs.width,
      vertical: false,
    },
    {
      name: 'Strukt activity bar right',
      at: actbar.x + actbar.width - 1,
      from: iframe.y + 50,
      to: iframe.y + iframe.height - 50,
      vertical: true,
    },
    {
      name: 'explorer right',
      at: sidebar.x + sidebar.width - 1,
      from: sidebar.y + 50,
      to: sidebar.y + sidebar.height - 50,
      vertical: true,
    },
    // Right of the last tab, where only the row's line runs.
    {
      name: 'editor tab row bottom',
      at: tabRow.y + tabRow.height - 1,
      from: lastTab.x + lastTab.width + 4,
      to: editorRight - 120,
      vertical: false,
    },
    {
      name: 'editor tab right',
      at: firstTab.x + firstTab.width - 1,
      from: firstTab.y + 6,
      to: firstTab.y + firstTab.height - 2,
      vertical: true,
      between: true,
    },
    { name: 'panel top', at: panel.y, from: panel.x + 10, to: panel.x + panel.width - 10, vertical: false },
    { name: 'AI panel left', at: agentTabs.x - 1, from: agentTabs.y + 50, to: status.y - 50, vertical: true },
    {
      name: 'AI tab row bottom',
      at: agentTabs.y + agentTabs.height - 1,
      from: agentTab.x + agentTab.width + 4,
      to: agentTabs.x + agentTabs.width - 4,
      vertical: false,
    },
    {
      name: 'AI tab right',
      at: agentTab.x + agentTab.width - 1,
      from: agentTab.y + 6,
      to: agentTab.y + agentTab.height - 2,
      vertical: true,
      between: true,
    },
    { name: 'status bar top', at: status.y, from: iframe.x, to: editorRight, vertical: false },
  ];
  const shot = await capture(app);
  // A part inside the editor can land half a pixel off its box (the workbench lays out in
  // fractions), so its line is looked for on the pixel the box gives and one either side: the
  // checks below still fail on a line that is missing, doubled or the wrong color.
  const settle = (e: Edge) => {
    const at = [0, 1, -1]
      .map((d) => ({ ...e, at: e.at + d }))
      .find((shifted) => measureEdge(shot, line, shifted).on > 0.9);
    return at ?? e;
  };
  const results = edges.map((e) => ({ ...measureEdge(shot, line, settle(e)), between: !!e.between }));
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/chrome-borders.json'),
    JSON.stringify({ online, line, results }, null, 2),
  );
  await win.screenshot({ path: path.join(import.meta.dirname, '../test-results/chrome-borders.png') });
  for (const r of results) {
    expect.soft(r.on, `${r.name} is drawn`).toBeGreaterThan(0.9);
    expect.soft(r.seen, `${r.name} shows`).toBeGreaterThan(0.9);
    // One pixel: the pixels just beside the line are not the line color too.
    if (!r.between) expect.soft(Math.max(r.before, r.after), `${r.name} is drawn once`).toBeLessThan(0.1);
  }

  // The AI panel's tab and the workbench's open tab: the same height, colors, font, borders,
  // accent on top (2px, in the accent color) and a close button. Measured on the tabs
  // themselves, not on two workbench tabs.
  const workbenchTab = frame.locator('.part.editor .tabs-container .tab.active');
  const aiTab = win.locator('[role="tablist"][aria-label="Agents"] [role="tab"]');
  const look = (el: HTMLElement) => {
    const s = getComputedStyle(el);
    return {
      height: el.getBoundingClientRect().height,
      background: s.backgroundColor,
      color: s.color,
      fontSize: s.fontSize,
      borderRight: `${s.borderRightWidth} ${s.borderRightStyle} ${s.borderRightColor}`,
      close: !!el.querySelector('button, .tab-actions .action-label'),
    };
  };
  const ai = await aiTab.evaluate(look);
  const wb = await workbenchTab.evaluate(look);
  expect(ai).toEqual(wb);
  const accentOf = async (b: { x: number; y: number }) => {
    const c = await capture(app);
    return [hex(c, b.x + 30, b.y), hex(c, b.x + 30, b.y + 1), hex(c, b.x + 30, b.y + 2)];
  };
  const aiBox = (await aiTab.boundingBox())!;
  const wbBox = (await workbenchTab.boundingBox())!;
  const [aiAccent, wbAccent] = [await accentOf(aiBox), await accentOf(wbBox)];
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/chrome-borders-tabs.json'),
    JSON.stringify({ ai, wb, aiAccent, wbAccent }, null, 2),
  );
  const accent = rgb(
    await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),
  );
  for (const rows of [aiAccent, wbAccent]) {
    expect(near(rows[0]!, accent) && near(rows[1]!, accent)).toBe(true);
    expect(near(rows[2]!, accent)).toBe(false);
  }

  // The workbench's parts in Strukt's sizes and colors (the design review's seams): side bar
  // and panel titles as tall as Strukt's panel titles, section headers as tall as the Space
  // panel's, body type at 13.5 px and labels at 11.5 px, and rows that hover, select and focus
  // in the app's colors.
  const shell = await win.evaluate(() => {
    const s = getComputedStyle(document.documentElement);
    const v = (k: string) => s.getPropertyValue(k).trim();
    return { panel: parseFloat(v('--h-panel')), hover: v('--hover'), sel: v('--sel'), accent: v('--accent') };
  });
  const parts = await frame.locator('.monaco-workbench').evaluate((root) => {
    const q = (s: string) => {
      const el = root.querySelector<HTMLElement>(s);
      if (!el) throw new Error(`not in the workbench: ${s}`);
      return el;
    };
    const h = (s: string) => q(s).getBoundingClientRect().height;
    const size = (s: string) => getComputedStyle(q(s)).fontSize;
    const css = getComputedStyle(root);
    const color = (k: string) => css.getPropertyValue(k).trim().toLowerCase();
    return {
      sideTitle: h('.part.sidebar > .composite.title'),
      panelTitle: h('.part.panel > .composite.title'),
      paneHeaders: [...root.querySelectorAll<HTMLElement>('.part.sidebar .pane-header')].map(
        (el) => el.getBoundingClientRect().height,
      ),
      tabLabel: size('.part.editor .tabs-container .tab .label-name'),
      row: size('.part.sidebar .monaco-list-row'),
      sideLabel: size('.part.sidebar > .composite.title .title-label h2'),
      paneLabel: size('.part.sidebar .pane-header h3.title'),
      panelTab: size('.part.panel .composite-bar .action-item:not(.icon) .action-label'),
      hover: color('--vscode-list-hoverBackground'),
      sel: color('--vscode-list-activeSelectionBackground'),
      inactiveSel: color('--vscode-list-inactiveSelectionBackground'),
      focus: color('--vscode-focusBorder'),
    };
  });
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/chrome-borders-parts.json'),
    JSON.stringify({ app: shell, parts }, null, 2),
  );
  expect.soft(parts.sideTitle, 'side bar title height').toBe(shell.panel);
  expect.soft(parts.panelTitle, 'panel title height').toBe(shell.panel);
  expect.soft(parts.paneHeaders.length, 'the explorer shows its sections').toBeGreaterThan(1);
  for (const height of parts.paneHeaders) expect.soft(height, 'section header height').toBe(30);
  expect.soft(parts.tabLabel, 'tab type').toBe('13.5px');
  expect.soft(parts.row, 'list row type').toBe('13.5px');
  for (const label of [parts.sideLabel, parts.paneLabel, parts.panelTab])
    expect.soft(label, 'label type').toBe('11.5px');
  expect.soft(parts.hover, 'row hover').toBe(shell.hover);
  expect.soft(parts.sel, 'row selection').toBe(shell.sel);
  expect.soft(parts.inactiveSel, 'row selection, list not focused').toBe(shell.sel);
  expect.soft(parts.focus, 'focus').toBe(shell.accent);
  await win.evaluate(() => localStorage.clear());
  await app.close();
});
