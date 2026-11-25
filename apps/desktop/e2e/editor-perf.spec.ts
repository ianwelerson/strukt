import { _electron as electron, expect, test, type Frame, type Page } from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh } from '@strukt/editor';
import { createLogger, struktPaths } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Editor responsiveness in the packaged app against the real pinned REH: switching tabs inside
// one workbench (keyboard and click, input to the paint that shows the other file), switching
// spaces, how many messages the frame posts the app meanwhile and the long tasks on both sides.
// Budgets are for an M-series Mac; numbers go to test-results/editor-perf.json.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;
test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

/** Tab switch, input → paint, p95 (ms). */
const TAB_SWITCH_P95_MS = 50;
/** Space switch, request → frame painted, p95 (ms); the plan's target is under 150. */
const SPACE_SWITCH_P95_MS = 150;
const FILES = 12;
const TITLES = ['Tabs one', 'Tabs two'];

let home: string;
let daemon: RunningDaemon | undefined;

/** A TypeScript file long enough that the editor has real work to render. */
function source(i: number): string {
  const lines = [`// File ${i}`, `export interface Row${i} { id: number; name: string; tags: string[] }`];
  for (let n = 0; n < 300; n++)
    lines.push(`export const value${i}_${n}: Row${i} = { id: ${n}, name: 'row ${n}', tags: ['a', 'b'] };`);
  return `${lines.join('\n')}\n`;
}

test.beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-perf-')));
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });
  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  TITLES.forEach((title, s) => {
    const repo = path.join(home, `repo-${s}`);
    mkdirSync(repo);
    for (let i = 1; i <= FILES; i++)
      writeFileSync(path.join(repo, `file-${String(i).padStart(2, '0')}.ts`), source(i));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    const project = core.projects.create({ repoPath: repo, name: `perf-${s}` });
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

const p = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? NaN;
};

interface Probe {
  /** Input → paint showing the other file, by keyboard and by click (ms). */
  key: number[];
  click: number[];
  longTasks: number[];
  /** Event Timing durations of keydown and pointerdown over 16 ms. */
  nextPaint: number[];
}

/**
 * In the frame: from each keydown or mousedown to the paint that shows a different file in the
 * active editor (the editor's `data-uri` changed), plus every long task meanwhile.
 */
async function installProbe(frame: Frame) {
  await frame.evaluate(() => {
    const w = window as unknown as { __perf: Probe };
    w.__perf = { key: [], click: [], longTasks: [], nextPaint: [] };
    const uri = () =>
      document
        .querySelector('.editor-group-container.active .editor-instance .monaco-editor')
        ?.getAttribute('data-uri') ?? null;
    let probe = 0;
    const start = (t0: number, src: 'key' | 'click') => {
      const id = ++probe;
      const before = uri();
      const tick = () => {
        if (id !== probe) return;
        const now = uri();
        if (now && now !== before) {
          // This frame paints the change; a task queued now runs right after that paint.
          setTimeout(() => w.__perf[src].push(Math.round(performance.now() - t0)), 0);
          return;
        }
        if (performance.now() - t0 < 3_000) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    // The key that switches (not its modifiers), and a press on a tab.
    window.addEventListener('keydown', (e) => e.key === 'ArrowRight' && start(e.timeStamp, 'key'), true);
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (!(e.target as Element | null)?.closest?.('.tab')) return;
        // Synthesized pointer events can carry a time stamp from another clock.
        const now = performance.now();
        start(Math.abs(now - e.timeStamp) < 1_000 ? e.timeStamp : now, 'click');
      },
      true,
    );
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        // Event Timing: from the input to the next paint the browser presented.
        if (entry.name === 'keydown' || entry.name === 'pointerdown')
          w.__perf.nextPaint.push(Math.round(entry.duration));
    }).observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.__perf.longTasks.push(Math.round(entry.duration));
    }).observe({ type: 'longtask' });
  });
}

type App = Awaited<ReturnType<typeof electron.launch>>;

/**
 * Samples the editor's part of the window every 40 ms (in the main process, from what the
 * window shows) and keeps the largest share of near-white pixels: a flash shows as a frame
 * that is mostly white or light gray, while dark editor text stays far below 2%.
 */
async function watchFlash(app: App): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    const state = { max: 0, timer: undefined as unknown as NodeJS.Timeout };
    const sample = async () => {
      const [width = 1440, height = 900] = w.getContentSize();
      const image = await w.webContents.capturePage({
        x: Math.round(width * 0.2),
        y: 140,
        width: Math.round(width * 0.45),
        height: height - 200,
      });
      const bitmap = image.toBitmap(); // BGRA
      let light = 0;
      for (let i = 0; i < bitmap.length; i += 4) {
        const luma = 0.0722 * bitmap[i]! + 0.7152 * bitmap[i + 1]! + 0.2126 * bitmap[i + 2]!;
        if (luma > 200) light++;
      }
      state.max = Math.max(state.max, light / (bitmap.length / 4 || 1));
    };
    state.timer = setInterval(() => void sample().catch(() => undefined), 40);
    (globalThis as unknown as { __flash: typeof state }).__flash = state;
  });
}

/** Stops sampling; the largest near-white share seen. */
const flashShare = (app: App): Promise<number> =>
  app.evaluate(() => {
    const state = (globalThis as unknown as { __flash: { max: number; timer: NodeJS.Timeout } }).__flash;
    clearInterval(state.timer);
    return Math.round(state.max * 1000) / 1000;
  });

test('switches editor tabs and spaces within budget', async () => {
  test.setTimeout(240_000);
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home },
  });
  const win = await app.firstWindow();
  await expect(win.getByTestId('app')).toBeVisible();
  // What the frames post the app, by type, and the app's own long tasks.
  await win.evaluate(() => {
    const w = window as unknown as { __msgs: Record<string, number>; __longTasks: number[] };
    w.__msgs = {};
    w.__longTasks = [];
    window.addEventListener('message', (e) => {
      if (!String(e.origin).startsWith('strukt-editor://')) return;
      const type = String((e.data as { type?: unknown } | null)?.type ?? '?');
      w.__msgs[type] = (w.__msgs[type] ?? 0) + 1;
    });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.__longTasks.push(Math.round(entry.duration));
    }).observe({ type: 'longtask' });
  });

  // Opening each space's editor for the first time, watched for a flash (see watchFlash).
  // The app starts the editor server as soon as it is connected (editor.warm), so the first
  // editor opens without waiting for it.
  const launched = Date.now();
  await expect.poll(() => daemon!.editor.status().state, { timeout: 30_000 }).toBe('running');
  const warmMs = Date.now() - launched;
  const opened: number[] = [];
  const flash: number[] = [];
  for (const title of TITLES) {
    await watchFlash(app);
    const t0 = Date.now();
    await goTo(win, title);
    const frame = win.frameLocator(`iframe[title="Editor for ${title}"]`);
    await expect(frame.getByRole('treeitem', { name: /file-01\.ts/ })).toBeVisible({ timeout: 60_000 });
    opened.push(Date.now() - t0);
    await win.waitForTimeout(500);
    flash.push(await flashShare(app));
  }
  // Where the time of each first open went (ms since the request): the server answered, the
  // frame's script ran, the workbench drew, and `ms` when it was restored.
  const loads = (
    JSON.parse((await win.getByTestId('editor-frames').getAttribute('data-timings')) ?? '[]') as {
      kind: string;
      ms: number;
      phases?: Record<string, number>;
    }[]
  ).filter((t) => t.kind === 'start');
  const title = TITLES[0]!;
  await goTo(win, title);
  const frameEl = win.locator(`iframe[title="Editor for ${title}"]`);
  await expect(frameEl).toHaveAttribute('data-state', 'active');
  const frame = (await (await frameEl.elementHandle())!.contentFrame())!;
  const workbench = win.frameLocator(`iframe[title="Editor for ${title}"]`);

  // Open every file as a kept (not preview) tab.
  for (let i = 1; i <= FILES; i++) {
    const name = `file-${String(i).padStart(2, '0')}.ts`;
    await workbench.getByRole('treeitem', { name: new RegExp(name.replace('.', '\\.')) }).dblclick();
    await expect(workbench.locator('.tabs-container .tab.active')).toContainText(name);
  }
  // Let language features and the extension hosts settle.
  await win.waitForTimeout(5_000);
  await installProbe(frame);
  await win.evaluate(() => {
    const w = window as unknown as { __msgs: Record<string, number>; __longTasks: number[] };
    w.__msgs = {};
    w.__longTasks = [];
  });

  const trace = process.env.STRUKT_E2E_TRACE ? await win.context().newCDPSession(win) : undefined;
  if (trace)
    await trace.send('Tracing.start', { categories: 'devtools.timeline,v8.execute,blink.user_timing' });

  // Keyboard: the next tab, around the tab bar twice.
  await workbench.locator('.editor-group-container.active .monaco-editor .view-lines').first().click();
  const KEYS = FILES * 2;
  const activeTab = workbench.locator('.editor-group-container.active .tabs-container .tab.active');
  for (let i = 0; i < KEYS; i++) {
    const was = await activeTab.textContent();
    // workbench.action.nextEditor, VS Code's own key for it (the web build drops it unless told)
    await win.keyboard.press('Meta+Alt+ArrowRight');
    await expect(activeTab).not.toHaveText(was ?? '');
    await win.waitForTimeout(120);
  }
  // Click: each tab in turn, jumping across the bar.
  const tabs = workbench.locator('.editor-group-container.active .tabs-container .tab');
  const CLICKS = FILES * 2;
  for (let i = 0; i < CLICKS; i++) {
    await tabs.nth((i * 5) % FILES).click();
    await win.waitForTimeout(120);
  }
  const inFrame = await frame.evaluate(() => (window as unknown as { __perf: Probe }).__perf);
  const inApp = await win.evaluate(() => {
    const w = window as unknown as { __msgs: Record<string, number>; __longTasks: number[] };
    return { messages: w.__msgs, longTasks: w.__longTasks };
  });

  if (trace) {
    const chunks: unknown[] = [];
    trace.on('Tracing.dataCollected', (e: { value: unknown[] }) => chunks.push(...e.value));
    const done = new Promise((resolve) => trace.once('Tracing.tracingComplete', resolve));
    await trace.send('Tracing.end');
    await done;
    writeFileSync(
      path.join(import.meta.dirname, '../test-results/editor-perf-trace.json'),
      JSON.stringify({ traceEvents: chunks }),
    );
  }

  // For reference: the same Event Timing measure in the app's own page (typing in the switcher).
  await win.evaluate(() => {
    const w = window as unknown as { __shellPaint: number[] };
    w.__shellPaint = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.name === 'keydown') w.__shellPaint.push(Math.round(entry.duration));
    }).observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
  });
  await win.getByRole('button', { name: 'Search and switch' }).click();
  await win
    .getByRole('combobox', { name: 'Search or run a command' })
    .pressSequentially('tabs', { delay: 120 });
  await win.keyboard.press('Escape');
  const shellPaint = await win.evaluate(() => (window as unknown as { __shellPaint: number[] }).__shellPaint);

  // Space switches.
  const before = JSON.parse((await win.getByTestId('editor-frames').getAttribute('data-timings')) ?? '[]');
  await watchFlash(app);
  for (let i = 0; i < 10; i++) await goTo(win, TITLES[(i + 1) % 2]!);
  await win.waitForTimeout(300);
  flash.push(await flashShare(app));
  await expect
    .poll(async () => {
      const all = JSON.parse((await win.getByTestId('editor-frames').getAttribute('data-timings')) ?? '[]');
      return all.filter((t: { kind: string }) => t.kind === 'switch').length;
    })
    .toBeGreaterThanOrEqual(before.filter((t: { kind: string }) => t.kind === 'switch').length + 8);
  const all = JSON.parse((await win.getByTestId('editor-frames').getAttribute('data-timings')) ?? '[]') as {
    kind: string;
    ms: number;
  }[];
  const spaceSwitches = all.filter((t) => t.kind === 'switch').map((t) => t.ms);

  const { key: keyboard, click } = inFrame;
  const stats = (v: number[]) => ({ n: v.length, p50: p(v, 0.5), p95: p(v, 0.95), max: Math.max(...v) });
  const report = {
    tabSwitch: {
      keyboard: stats(keyboard),
      click: stats(click),
      inputToNextPaint: stats(inFrame.nextPaint),
      appInputToNextPaint: shellPaint.length ? stats(shellPaint) : null,
    },
    spaceSwitch: { n: spaceSwitches.length, p50: p(spaceSwitches, 0.5), p95: p(spaceSwitches, 0.95) },
    firstOpenMs: opened,
    serverWarmAfterLaunchMs: warmMs,
    firstOpens: loads.map((t) => ({ restored: t.ms, ...t.phases })),
    flashShare: flash,
    frameLongTasks: inFrame.longTasks,
    appLongTasks: inApp.longTasks,
    frameMessagesDuringTabSwitches: inApp.messages,
  };
  console.log(`[editor-perf] ${JSON.stringify(report)}`);
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/editor-perf.json'),
    JSON.stringify(report, null, 2),
  );
  // No flash at any step of an editor's first open or of the space switches.
  // (Dense code on screen stays under 10%; a flash fills the editor's part of the window.)
  for (const share of flash) expect(share).toBeLessThan(0.3);
  expect(keyboard).toHaveLength(KEYS);
  expect(click).toHaveLength(CLICKS);
  expect(p(keyboard, 0.95)).toBeLessThan(TAB_SWITCH_P95_MS);
  expect(p(click, 0.95)).toBeLessThan(TAB_SWITCH_P95_MS);
  // The frame tells the app about its editor only when something it shows changed, not on
  // every switch (the status bar's cursor and language wait for things to be quiet).
  expect(inApp.messages['strukt-editor-state'] ?? 0).toBeLessThan(KEYS + CLICKS);
  expect(p(spaceSwitches, 0.95)).toBeLessThan(SPACE_SWITCH_P95_MS);

  await win.evaluate(() => localStorage.clear());
  await app.close();
});
