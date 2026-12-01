import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  editorFrame,
  frameOf,
  goTo,
  installFrameProbe,
  launchApp,
  poolTimings,
  projectRow,
  showSidebar,
  shellProbe,
  summary,
  takeFrameProbe,
  type Launched,
} from '../perf/app';
import { createFixture, executablePath, fileName, type Fixture } from '../perf/fixture';

// Performance budgets (D19.3) in the packaged app, on its own engine with the scripted fake
// agent: cold start, switching spaces, switching and opening files in the editor, the project
// page and dashboards. Each measure runs a few times first to warm up, then compares the median
// with its budget. Every number goes to test-results/budgets.json. Budgets are for an
// M-series Mac; docs/performance.md says how each one is measured.
test.skip(!existsSync(executablePath), 'Run `STRUKT_E2E=1 pnpm --filter @strukt/desktop package` first');
// GitHub's shared macOS runners are slower than the Mac the budgets are for, so there they'd
// measure the runner. `pnpm test:e2e` on a Mac runs them.
test.skip(Boolean(process.env.CI), 'Budgets are measured on a Mac, not on CI runners');

/** Budgets in ms, compared with the median. */
export const BUDGETS = {
  /** Launch → the shell answers ⌘K with the engine's spaces. */
  coldStartShell: 3_000,
  /** Launch → the editor of the space the app reopens on is restored and takes input. */
  coldStartEditor: 3_000,
  /** The same two with the engine stopped first, so the app starts it. */
  coldStartShellEngineDown: 3_000,
  coldStartEditorEngineDown: 3_000,
  /** A warm space's editor shown (the frame's `shown` milestone). */
  spaceSwitch: 150,
  /** ⌥⌘→ or a click on a tab → the paint that shows the other file. */
  tabSwitch: 50,
  /** The same while the space's AI streams its reply. */
  tabSwitchWhileStreaming: 50,
  /** A click on a file in the explorer → the paint that shows it, the first time. */
  openFile: 150,
  /** A click on a project in the sidebar → its page with its spaces. */
  projectPage: 300,
  /** The Dashboards tab → its widgets with their rows. */
  projectDashboard: 300,
  homeDashboard: 300,
} as const;

type Budget = keyof typeof BUDGETS;
const WARMUP = 2;
const results: Partial<Record<Budget, ReturnType<typeof summary> & { budget: number; at: string }>> = {};
const extra: Record<string, unknown> = {};
let fx: Fixture;

function record(name: Budget, samples: number[]) {
  const measured = samples.slice(WARMUP);
  results[name] = { budget: BUDGETS[name], ...summary(measured), at: new Date().toISOString() };
  console.log(`[budgets] ${name}: ${JSON.stringify(results[name])}`);
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  fx = await createFixture({ projects: 2, spaces: 4, files: 12 });
});

test.afterAll(async () => {
  // Merged into the file: a test that failed hard restarts the worker, which writes again.
  const out = path.join(import.meta.dirname, '../test-results');
  const file = path.join(out, 'budgets.json');
  mkdirSync(out, { recursive: true });
  const before = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as { results?: object; extra?: object })
    : {};
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        at: new Date().toISOString(),
        machine: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, memoryGb: os.totalmem() / 2 ** 30 },
        results: { ...before.results, ...results },
        extra: { ...before.extra, ...extra },
      },
      null,
      2,
    )}\n`,
  );
  await fx?.dispose();
});

const space = (n: number) => fx.spaces[n]!;

/** Launch → ⌘K lists the engine's spaces; launch → the reopened editor restored. */
async function coldStart(launched: Launched, editorSpaceId: string) {
  const { win, spawnedAt } = launched;
  // The shell is drawn and answers ⌘K with the engine's spaces in the switcher.
  await expect(win.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
  // Until you click or type, the keys stay with the app, even once the editor is restored: else
  // ⌘K starts one of the editor's chords. (Keys from the test reach the page whether or not
  // another app is in front, so this doesn't depend on what else runs on the Mac.)
  expect(await win.evaluate(() => document.activeElement?.tagName), 'the keys are with the app').not.toBe(
    'IFRAME',
  );
  await win.keyboard.press('Meta+k');
  await expect(win.getByRole('option', { name: /Soak space 2/ }).first()).toBeVisible({ timeout: 30_000 });
  const shell = Date.now() - spawnedAt;
  await win.keyboard.press('Escape');
  await expect
    .poll(() => launched.frameEvents.some((e) => e.spaceId === editorSpaceId && e.milestone === 'restored'), {
      timeout: 60_000,
    })
    .toBe(true);
  const restored = launched.frameEvents.find(
    (e) => e.spaceId === editorSpaceId && e.milestone === 'restored',
  )!;
  const phases = Object.fromEntries(
    launched.frameEvents
      .filter((e) => e.spaceId === editorSpaceId)
      .map((e) => [e.milestone, Math.round(e.wall - spawnedAt)]),
  );
  return { shell, editor: Math.round(restored.wall - spawnedAt), phases };
}

test('cold start', async () => {
  test.setTimeout(600_000);
  // The first launch opens Soak space 1, so every later launch reopens it.
  const first = await launchApp(fx);
  await goTo(first.win, space(0).title);
  await expect(frameOf(first.win, space(0).title).locator('.monaco-workbench')).toBeVisible({
    timeout: 60_000,
  });
  await first.win.waitForTimeout(1_000);
  await first.app.close();

  const shell: number[] = [];
  const editor: number[] = [];
  const phases: unknown[] = [];
  for (let i = 0; i < WARMUP + 5; i++) {
    const launched = await launchApp(fx);
    const r = await coldStart(launched, space(0).id);
    shell.push(r.shell);
    editor.push(r.editor);
    phases.push(r.phases);
    await launched.app.close();
  }
  record('coldStartShell', shell);
  record('coldStartEditor', editor);

  // With the engine stopped (after a restart of the Mac, say): the app starts it.
  const shellDown: number[] = [];
  const editorDown: number[] = [];
  for (let i = 0; i < WARMUP + 3; i++) {
    await fx.stopEngine();
    const launched = await launchApp(fx);
    const r = await coldStart(launched, space(0).id);
    shellDown.push(r.shell);
    editorDown.push(r.editor);
    phases.push(r.phases);
    await launched.app.close();
  }
  await fx.reconnect();
  record('coldStartShellEngineDown', shellDown);
  record('coldStartEditorEngineDown', editorDown);
  extra.coldStartPhases = phases;
  for (const name of [
    'coldStartShell',
    'coldStartEditor',
    'coldStartShellEngineDown',
    'coldStartEditorEngineDown',
  ] as const)
    expect.soft(results[name]!.median, name).toBeLessThan(BUDGETS[name]);
});

async function openAll(win: Page, title: string, files: number) {
  const workbench = frameOf(win, title);
  for (let i = 1; i <= files; i++) {
    const name = fileName(i);
    await workbench.getByRole('treeitem', { name: new RegExp(name.replace('.', '\\.')) }).dblclick();
    await expect(workbench.locator('.tabs-container .tab.active')).toContainText(name);
  }
}

async function switchTabs(win: Page, title: string, keys: number, clicks: number) {
  const workbench = frameOf(win, title);
  const activeTab = workbench.locator('.editor-group-container.active .tabs-container .tab.active');
  await workbench.locator('.editor-group-container.active .monaco-editor .view-lines').first().click();
  for (let i = 0; i < keys; i++) {
    const was = await activeTab.textContent();
    // workbench.action.nextEditor, VS Code's own key for it.
    await win.keyboard.press('Meta+Alt+ArrowRight');
    await expect(activeTab).not.toHaveText(was ?? '');
    await win.waitForTimeout(100);
  }
  const tabs = workbench.locator('.editor-group-container.active .tabs-container .tab');
  const count = await tabs.count();
  for (let i = 0; i < clicks; i++) {
    await tabs.nth((i * 5 + 1) % count).click();
    await win.waitForTimeout(100);
  }
}

test('switching spaces and files, the project page and dashboards', async () => {
  test.setTimeout(600_000);
  const launched = await launchApp(fx, 'electron-warm');
  const { app, win } = launched;
  try {
    await expect(win.getByTestId('app')).toBeVisible();
    // Three editors loaded (the pool keeps the active one and two more warm).
    for (const n of [2, 1, 0]) {
      await goTo(win, space(n).title);
      await expect(frameOf(win, space(n).title).getByRole('treeitem', { name: /file-01\.ts/ })).toBeVisible({
        timeout: 60_000,
      });
    }
    await openAll(win, space(0).title, 12);
    await win.waitForTimeout(3_000);

    // Space switches between two warm editors. None of them may load an editor again.
    const boots = () => launched.frameEvents.filter((e) => e.milestone === 'script').length;
    const bootsBefore = boots();
    const switches: number[] = [];
    for (let i = 0; i < WARMUP + 20; i++) {
      const to = space(i % 2 === 0 ? 1 : 0);
      const before = (await poolTimings(win)).length;
      await goTo(win, to.title);
      // The next timing for this space: a warm switch. A wake (the editor reloaded) fails at once.
      await expect
        .poll(async () => {
          const t = await poolTimings(win);
          const last = t.at(-1);
          return (t.length > before || t.length === 10) && last?.spaceId === to.id ? last.kind : null;
        })
        .not.toBeNull();
      expect((await poolTimings(win)).at(-1), 'a warm space switch reloaded its editor').toMatchObject({
        spaceId: to.id,
        kind: 'switch',
      });
      switches.push((await poolTimings(win)).at(-1)!.ms);
    }
    record('spaceSwitch', switches);
    expect(boots(), 'editors loaded again by warm switches').toBe(bootsBefore);

    // Tab switches in the first space.
    await goTo(win, space(0).title);
    const frame = await editorFrame(win, space(0).title);
    await installFrameProbe(frame);
    await switchTabs(win, space(0).title, WARMUP + 24, 24);
    const idle = await takeFrameProbe(frame);
    record('tabSwitch', idle.tab);
    extra.tabSwitch = { nextPaint: summary(idle.nextPaint), longTasks: idle.longTasks };

    // The same while the AI answers: a few messages queue up and stream one after another.
    const api = fx.client.api;
    for (let i = 0; i < 6; i++)
      await api.ai.send.mutate({
        spaceId: space(0).id,
        text: `Stream a long answer number ${i} about every file in this repo and what each one exports, with notes on the rows, their ids, names and tags, and what the tests should cover next`,
      });
    await expect(win.getByText(/^Done: Stream a long answer number 0/)).toBeVisible({ timeout: 30_000 });
    await switchTabs(win, space(0).title, WARMUP + 24, 0);
    const busy = await takeFrameProbe(frame);
    record('tabSwitchWhileStreaming', busy.tab);
    extra.tabSwitchWhileStreaming = { nextPaint: summary(busy.nextPaint), longTasks: busy.longTasks };

    // Opening files for the first time, in another space: a click in the explorer opens a preview.
    await goTo(win, space(1).title);
    const other = await editorFrame(win, space(1).title);
    await installFrameProbe(other);
    const workbench = frameOf(win, space(1).title);
    for (let i = 1; i <= 12; i++) {
      const name = fileName(i);
      await workbench.getByRole('treeitem', { name: new RegExp(name.replace('.', '\\.')) }).click();
      await expect(workbench.locator('.tabs-container .tab.active')).toContainText(name);
      await win.waitForTimeout(150);
    }
    const opened = await takeFrameProbe(other);
    record('openFile', opened.open);

    // The project page, from a space.
    const project = fx.projects[0]!;
    const page: number[] = [];
    const dash: number[] = [];
    for (let i = 0; i < WARMUP + 5; i++) {
      await goTo(win, space(1).title);
      const toPage = await shellProbe(
        win,
        `section[aria-label="${project.name}"] section[aria-label="Spaces"]`,
      );
      await showSidebar(win);
      await projectRow(win, project.name).click();
      page.push(await toPage.done());
      const toDash = await shellProbe(win, 'main [data-widget="latest"] [role="cell"]');
      await win.getByRole('tab', { name: /^Dashboards/ }).click();
      dash.push(await toDash.done());
      await win.getByRole('tab', { name: 'Overview' }).click();
    }
    record('projectPage', page);
    record('projectDashboard', dash);

    // Home's Dashboards tab.
    const home: number[] = [];
    for (let i = 0; i < WARMUP + 5; i++) {
      await win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' }).click();
      await win.getByRole('tab', { name: 'Chat' }).click();
      const toDash = await shellProbe(win, 'main [data-widget="latest"] [role="cell"]');
      await win.getByRole('tab', { name: 'Dashboards' }).click();
      home.push(await toDash.done());
    }
    record('homeDashboard', home);

    for (const name of [
      'spaceSwitch',
      'tabSwitch',
      'tabSwitchWhileStreaming',
      'openFile',
      'projectPage',
      'projectDashboard',
      'homeDashboard',
    ] as const) {
      expect.soft(results[name]!.n, `${name} samples`).toBeGreaterThan(3);
      expect.soft(results[name]!.median, name).toBeLessThan(BUDGETS[name]);
    }
  } finally {
    await app.close();
  }
});
