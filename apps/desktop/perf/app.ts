/**
 * Driving and measuring the packaged app for the budget tests and the soak: launching it on a
 * fixture, moving between spaces, and probes that time an input to the paint that shows its
 * result, inside the shell or inside an editor frame.
 */
import {
  _electron as electron,
  type ElectronApplication,
  type Frame,
  type FrameLocator,
  type Locator,
  type Page,
} from '@playwright/test';
import path from 'node:path';
import { executablePath } from './fixture';

export interface Launched {
  app: ElectronApplication;
  win: Page;
  /** Wall-clock time just before the app process was spawned. */
  spawnedAt: number;
  /** Milestones the editor frames logged, with their wall-clock time. */
  frameEvents: { spaceId: string; milestone: string; wall: number }[];
}

/** Launches the packaged app on a fixture's data, with its own Electron profile. */
export async function launchApp(
  fx: { home: string; env: NodeJS.ProcessEnv },
  profile = 'electron',
): Promise<Launched> {
  const frameEvents: Launched['frameEvents'] = [];
  const spawnedAt = Date.now();
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${path.join(fx.home, profile)}`],
    env: Object.fromEntries(
      Object.entries(fx.env).filter((e): e is [string, string] => typeof e[1] === 'string'),
    ),
  });
  const win = await app.firstWindow();
  // Frames log their boot milestones (apps/editor-frame/src/metrics.ts) with a wall-clock time.
  win.on('console', (message) => {
    const text = message.text();
    const at = text.indexOf('[strukt-editor] ');
    if (at < 0) return;
    try {
      const e = JSON.parse(text.slice(at + 16)) as { spaceId: string; milestone: string; wall: number };
      frameEvents.push({ spaceId: e.spaceId, milestone: e.milestone, wall: e.wall });
    } catch {
      // Not a milestone.
    }
  });
  return { app, win, spawnedAt, frameEvents };
}

/** How a quit went: how long from the request to the process's exit, and each step on the way. */
export interface Quit {
  ms: number;
  /** It didn't close in time and was killed. */
  killed: boolean;
  /** The app asked what happens to running work (answered "Keep working" unless told not to). */
  asked: boolean;
  /** The app's quit events and the question, in ms since the request. */
  steps: { what: string; ms: number }[];
}

/** Quits taking longer than this are a finding: quitting must be prompt (it was 0.2 s on 24 Nov). */
export const QUIT_BUDGET_MS = 5_000;

/**
 * Quits the app as a person would, and kills it when it doesn't close in time. With work running
 * (a space waiting for you counts) the app asks before quitting; nobody answers that dialog in a
 * run, so it is answered "Keep working", the dialog's default, and the engine carries on. With
 * `answer: false` the question stays open, as in a run before 24 November (killed after 20 s).
 */
export async function quitApp(
  launched: Launched,
  { ms = 20_000, answer = true }: { ms?: number; answer?: boolean } = {},
): Promise<Quit> {
  const { app } = launched;
  const proc = app.process();
  const lines: string[] = [];
  const onData = (chunk: Buffer) => lines.push(...chunk.toString().split('\n'));
  proc.stdout?.on('data', onData);
  const exited = new Promise<number>((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) resolve(Date.now());
    else proc.once('exit', () => resolve(Date.now()));
  });
  // A main process that doesn't answer is killed below like one that doesn't quit.
  await Promise.race([
    (async () => {
      await app.evaluate('globalThis.__name ??= (f) => f; 0' as never);
      await app.evaluate(({ app: electronApp, dialog }, answer) => {
        const note = (what: string) => console.log(`[quit-timing] ${what} ${Date.now()}`);
        const original = dialog.showMessageBox.bind(dialog);
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...a: unknown[]) => {
          note('asked');
          if (answer) return { response: 0, checkboxChecked: false };
          return (original as (...x: unknown[]) => unknown)(...a);
        };
        electronApp.on('before-quit', () => note('before-quit'));
        electronApp.on('will-quit', () => note('will-quit'));
        electronApp.on('quit', () => note('quit'));
      }, answer);
    })().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 5_000)),
  ]);
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), ms);
  });
  const closed = app.close().then(
    () => 'closed' as const,
    () => 'closed' as const,
  );
  const result = await Promise.race([closed, timedOut]);
  clearTimeout(timer);
  const killed = result !== 'closed';
  if (killed && proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
  const end = await exited;
  proc.stdout?.off('data', onData);
  const steps = lines.flatMap((l) => {
    const m = /\[quit-timing\] (\S+) (\d+)/.exec(l);
    return m ? [{ what: m[1]!, ms: Number(m[2]) - started }] : [];
  });
  return { ms: end - started, killed, asked: steps.some((s) => s.what === 'asked'), steps };
}

/** Quits the app (see `quitApp`). Returns whether it had to kill it. */
export async function closeApp(launched: Launched | undefined, ms = 20_000): Promise<boolean> {
  if (!launched) return false;
  return (await quitApp(launched, { ms })).killed;
}

/**
 * tsx (which runs the soak) keeps function names with an `__name` helper that only exists in
 * this process; functions sent to a page or to the app's main process call it there. Defines it
 * as a no-op where they run. Playwright's own runner doesn't need it, and it does no harm there.
 */
export async function nameShim(target: { evaluate(expression: string): Promise<unknown> }): Promise<void> {
  await target.evaluate('globalThis.__name ??= (f) => f; 0');
}

export const median = (values: number[]): number => percentile(values, 0.5);

export function percentile(values: number[], q: number): number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

export const summary = (values: number[]) => ({
  n: values.length,
  median: median(values),
  p95: percentile(values, 0.95),
  max: values.length ? Math.max(...values) : NaN,
});

/** Opens a space or a view through the switcher (⌘K), retrying while the list catches up. */
export async function goTo(win: Page, title: string, heading: string = title): Promise<void> {
  const box = win.getByRole('combobox', { name: 'Search or run a command' });
  const h1 = win.getByRole('heading', { level: 1, name: heading, exact: true });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      if (await h1.isVisible()) return;
      if (!(await box.isVisible())) await win.getByRole('button', { name: 'Search and switch' }).click();
      await box.fill(title);
      const first = win.getByRole('option').first();
      await first.waitFor({ timeout: 3_000 });
      if (!((await first.textContent()) ?? '').includes(title)) throw new Error('not listed yet');
      await first.click();
      await h1.waitFor({ timeout: 5_000 });
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await win.keyboard.press('Escape').catch(() => undefined);
      await win.waitForTimeout(300);
    }
  }
}

/** Shows the sidebar when it is folded into the rail (a space view may fold it). */
export async function showSidebar(win: Page): Promise<void> {
  const show = win.getByRole('button', { name: 'Open the sidebar' });
  if (await show.isVisible()) await show.click();
  await win.getByRole('button', { name: 'Fold the sidebar to the rail' }).waitFor({ timeout: 5_000 });
}

/** The project's row in the sidebar, named "web, harbor/apps/web". */
export const projectRow = (win: Page, name: string) =>
  win
    .getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: new RegExp(`^${name}, `) })
    .first();

export const frameOf = (win: Page, title: string): FrameLocator =>
  win.frameLocator(`iframe[title="Editor for ${title}"]`);

/**
 * Opens a space's terminal and gives its xterm. The terminal is the app's dock under the editor
 * (ADR 0064), never a panel inside the workbench, and the editor may open with its bottom panel
 * hidden. So: ⌃` in the editor, as you would, and the header's Terminal button when that
 * doesn't bring the dock up.
 */
export async function openTerminal(win: Page, title: string): Promise<Locator> {
  const dock = win.getByRole('region', { name: 'Terminal' });
  const term = dock.locator('.xterm').locator('visible=true').first();
  if (await term.isVisible().catch(() => false)) return term;
  await frameOf(win, title)
    .locator('.monaco-workbench')
    .first()
    .click({ position: { x: 400, y: 300 } });
  await win.keyboard.press('Control+Backquote');
  try {
    await term.waitFor({ timeout: 10_000 });
  } catch {
    await win
      .getByRole('button', { name: /^Terminal/ })
      .first()
      .click();
    await term.waitFor({ timeout: 30_000 });
  }
  return term;
}

/**
 * The Playwright frame of a space's editor, once its iframe is in the page. The element handle
 * is let go at once: a handle pins its iframe in the window's heap (a DevTools global handle),
 * so every editor that slept and woke would stay there, with its listeners, for the whole run.
 */
export async function editorFrame(win: Page, title: string): Promise<Frame> {
  const handle = await win.locator(`iframe[title="Editor for ${title}"]`).elementHandle({ timeout: 60_000 });
  try {
    const frame = await handle?.contentFrame();
    if (!frame) throw new Error(`No editor frame for ${title}.`);
    return frame;
  } finally {
    await handle?.dispose();
  }
}

/** The pool's latest timings (apps/ui/src/editor/pool.ts), as the editor slot exposes them. */
export async function poolTimings(win: Page): Promise<{ spaceId: string; kind: string; ms: number }[]> {
  const raw = await win.getByTestId('editor-frames').getAttribute('data-timings');
  return JSON.parse(raw ?? '[]') as { spaceId: string; kind: string; ms: number }[];
}

/** Probe results inside an editor frame. */
export interface FrameProbe {
  /** Input → the paint that shows another file in the active editor (ms). */
  tab: number[];
  /** A click on a file in the explorer → the paint that shows it (ms). */
  open: number[];
  /** Event Timing durations of keydown and pointerdown (input → next presented paint). */
  nextPaint: number[];
  longTasks: number[];
}

/**
 * Installs, in an editor frame, timers from an input to the paint that shows a different file in
 * the active editor (its `data-uri` changed): ⌥⌘→ and clicks on tabs count as tab switches,
 * clicks in the explorer as opening a file. Long tasks are kept too. Safe to call again.
 */
export async function installFrameProbe(frame: Frame): Promise<void> {
  await nameShim(frame);
  await frame.evaluate(() => {
    const w = window as unknown as { __perf?: FrameProbe };
    if (w.__perf) return;
    const perf: FrameProbe = { tab: [], open: [], nextPaint: [], longTasks: [] };
    w.__perf = perf;
    const uri = () =>
      document
        .querySelector('.editor-group-container.active .editor-instance .monaco-editor')
        ?.getAttribute('data-uri') ?? null;
    let probe = 0;
    const start = (t0: number, into: 'tab' | 'open') => {
      const id = ++probe;
      const before = uri();
      const tick = () => {
        if (id !== probe) return;
        const now = uri();
        if (now && now !== before) {
          // This frame paints the change; a task queued now runs right after that paint.
          setTimeout(() => perf[into].push(Math.round(performance.now() - t0)), 0);
          return;
        }
        if (performance.now() - t0 < 5_000) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    // Synthesized events can carry a time stamp from another clock.
    const stamp = (e: Event) => {
      const now = performance.now();
      return Math.abs(now - e.timeStamp) < 1_000 ? e.timeStamp : now;
    };
    window.addEventListener(
      'keydown',
      (e) => e.key === 'ArrowRight' && e.metaKey && start(stamp(e), 'tab'),
      true,
    );
    window.addEventListener(
      'pointerdown',
      (e) => {
        const target = e.target as Element | null;
        if (target?.closest?.('.tabs-container .tab')) start(stamp(e), 'tab');
        else if (target?.closest?.('.explorer-folders-view .monaco-list-row')) start(stamp(e), 'open');
      },
      true,
    );
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.name === 'keydown' || entry.name === 'pointerdown')
          perf.nextPaint.push(Math.round(entry.duration));
    }).observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) perf.longTasks.push(Math.round(entry.duration));
    }).observe({ type: 'longtask' });
  });
}

/** Takes (and clears) what the frame probe measured so far. */
export async function takeFrameProbe(frame: Frame): Promise<FrameProbe> {
  return frame.evaluate(() => {
    const perf = (window as unknown as { __perf?: FrameProbe }).__perf;
    if (!perf) return { tab: [], open: [], nextPaint: [], longTasks: [] };
    // Emptied in place: the listeners and observers push into this same object.
    const take = (values: number[]) => values.splice(0, values.length);
    return {
      tab: take(perf.tab),
      open: take(perf.open),
      nextPaint: take(perf.nextPaint),
      longTasks: take(perf.longTasks),
    };
  });
}

/**
 * Times, in the shell's page, from the next pointerdown or keydown to the paint after which
 * `selector` matches an element (with `text` in it, when given). Call `start` before the input
 * and await `done` after it.
 */
export async function shellProbe(
  win: Page,
  selector: string,
  text?: string,
): Promise<{ done: () => Promise<number> }> {
  await nameShim(win);
  await win.evaluate(
    ({ selector, text }) => {
      const w = window as unknown as { __shellProbe?: Promise<number> };
      w.__shellProbe = new Promise<number>((resolve) => {
        const ready = () =>
          [...document.querySelectorAll(selector)].some(
            (el) => (el as HTMLElement).offsetParent !== null && (!text || el.textContent?.includes(text)),
          );
        const begin = (e: Event) => {
          window.removeEventListener('pointerdown', begin, true);
          window.removeEventListener('keydown', begin, true);
          const now = performance.now();
          const t0 = Math.abs(now - e.timeStamp) < 1_000 ? e.timeStamp : now;
          const tick = () => {
            if (ready()) setTimeout(() => resolve(Math.round(performance.now() - t0)), 0);
            else if (performance.now() - t0 < 15_000) requestAnimationFrame(tick);
            else resolve(NaN);
          };
          requestAnimationFrame(tick);
        };
        window.addEventListener('pointerdown', begin, true);
        window.addEventListener('keydown', begin, true);
      });
    },
    { selector, text },
  );
  return {
    done: () => win.evaluate(() => (window as unknown as { __shellProbe: Promise<number> }).__shellProbe),
  };
}
