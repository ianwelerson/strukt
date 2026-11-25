import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createCore } from '@strukt/core';
import { runDaemon, type RunningDaemon } from '@strukt/daemon';
import { eq, openDatabase, spaces } from '@strukt/db';
import { ensureReh } from '@strukt/editor';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, createFakeSmallModel } from '@strukt/providers/testing';
import { createLogger, struktPaths } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { editorFrame } from '../perf/app';

// The soak of 6 November flagged the window's event listeners growing faster than the
// conversation on screen explains (431 to 1332 in 2h20). This splits the growth by what the
// window does: AI turns, warm space switches, and leaving a space for Home and back.
const executablePath = path.resolve(
  import.meta.dirname,
  `../out/Strukt-darwin-${process.arch}/Strukt.app/Contents/MacOS/Strukt`,
);
const archive = process.env.STRUKT_E2E_REH_ARCHIVE;
test.skip(!existsSync(executablePath), 'Run `pnpm package` first');
test.skip(!archive, 'Set STRUKT_E2E_REH_ARCHIVE to the pinned VSCodium REH tarball');

const TITLES = ['First space', 'Second space', 'Third space', 'Fourth space'];
let home: string;
let daemon: RunningDaemon | undefined;

test.beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-e2e-listeners-')));
  await ensureReh({ root: path.join(home, 'editor'), archive: archive! });
  const database = openDatabase({ file: struktPaths(home).db });
  const core = createCore(database);
  TITLES.forEach((title, i) => {
    const repo = path.join(home, `repo-${i}`);
    mkdirSync(repo);
    writeFileSync(path.join(repo, 'README.md'), `# Space ${i}\n`);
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
  const fake = createFakeProvider({ id: 'claude', displayName: 'Claude' });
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
  await daemon?.stop('asked');
  rmSync(home, { recursive: true, force: true });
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

/**
 * The window's listeners once garbage collection has settled, and the elements of the
 * conversation on screen. One collection can leave listeners that were already removed in the
 * count: the run of 9 November read 405 after one and 386 after the next, with the same live
 * listeners on every object of the page. So it collects until two counts in a row agree.
 */
async function count(app: ElectronApplication, win: Page) {
  const session = await app.context().newCDPSession(win);
  try {
    const settled = async () => {
      await session.send('HeapProfiler.collectGarbage');
      return session.send('Memory.getDOMCounters');
    };
    let dom = await settled();
    for (let i = 0; i < 5; i++) {
      const next = await settled();
      const same = next.jsEventListeners === dom.jsEventListeners && next.nodes === dom.nodes;
      dom = next;
      if (same) break;
    }
    const conversation = await win.evaluate(
      () => document.querySelectorAll('[data-testid="timeline"] *').length,
    );
    return { listeners: dom.jsEventListeners, nodes: dom.nodes, conversation };
  } finally {
    await session.detach();
  }
}

let shown: Page | undefined;
test.afterEach(async () => {
  const info = test.info();
  if (info.status !== 'passed')
    await shown
      ?.screenshot({ path: path.join(import.meta.dirname, '../test-results/window-listeners-failed.png') })
      .catch(() => {});
});

test("the window's listeners stay flat as you work", async () => {
  test.setTimeout(300_000);
  const app = await electron.launch({
    executablePath,
    args: [`--user-data-dir=${path.join(home, 'electron')}`],
    env: { ...process.env, STRUKT_HOME: home },
  });
  const win = await app.firstWindow();
  shown = win;
  await expect(win.getByTestId('app')).toBeVisible();
  for (const t of [TITLES[0]!, TITLES[1]!, TITLES[0]!]) {
    await goTo(win, t);
    await expect(
      win.frameLocator(`iframe[title="Editor for ${t}"]`).locator('.monaco-workbench'),
    ).toBeVisible({
      timeout: 30_000,
    });
  }
  const N = 15;
  // Counts are taken once the first space's conversation is back on screen.
  // A space you just went to may still be waking its editor: its notice and the frame's first
  // paint hold listeners for a moment, so counts wait until the editor is ready too.
  const conversationShown = async () => {
    await expect(win.getByTestId('timeline').last()).toContainText(`Done: turn ${N - 1}.`, {
      timeout: 20_000,
    });
    await expect(win.getByTestId('editor-slot')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  };
  const box = win.getByRole('textbox', { name: 'Message Claude' });
  // One turn first, so the conversation's own parts exist before measuring.
  await box.fill('hello');
  await box.press('Enter');
  await expect(win.getByTestId('timeline').last()).toContainText('Done: hello', { timeout: 20_000 });
  const start = await count(app, win);

  for (let i = 0; i < N; i++) {
    await box.fill(`turn ${i}`);
    await box.press('Enter');
    await expect(win.getByTestId('timeline').last()).toContainText(`Done: turn ${i}`, { timeout: 20_000 });
  }
  const afterTurns = await count(app, win);

  for (let i = 0; i < N; i++) {
    await goTo(win, TITLES[1]!);
    await goTo(win, TITLES[0]!);
  }
  await conversationShown();
  const afterSwitches = await count(app, win);

  // Four spaces in turn: the pool keeps three editors, so each move wakes one that slept.
  for (let i = 0; i < 5; i++)
    for (const t of [TITLES[1]!, TITLES[2]!, TITLES[3]!, TITLES[0]!]) await goTo(win, t);
  await conversationShown();
  const afterWakes = await count(app, win);

  // The same wakes while looking inside each editor, as the soak's probes do. A handle on an
  // iframe kept every editor that slept in the window's heap, with its load listener (the soak
  // of 9 November: about one listener per editor that woke).
  const inspectRound = async () => {
    for (const t of [TITLES[1]!, TITLES[2]!, TITLES[3]!, TITLES[0]!]) {
      await goTo(win, t);
      await expect(
        win.frameLocator(`iframe[title="Editor for ${t}"]`).locator('.monaco-workbench'),
      ).toBeVisible({ timeout: 30_000 });
      await (await editorFrame(win, t)).evaluate(() => document.title);
    }
  };
  // The first look inside the frames adds a few listeners once; the iterations after must add none.
  await inspectRound();
  await conversationShown();
  const inspectedStart = await count(app, win);
  for (let i = 0; i < 5; i++) await inspectRound();
  await conversationShown();
  const afterInspected = await count(app, win);

  for (let i = 0; i < N; i++) {
    await win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' }).click();
    await expect(win.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await goTo(win, TITLES[0]!);
  }
  await conversationShown();
  const afterHome = await count(app, win);

  const views = win.getByRole('tablist', { name: 'Project view' });
  for (let i = 0; i < N; i++) {
    // With the sidebar folded, a project opens from its card.
    await openProject(win, 'repo-0');
    await views.getByRole('tab', { name: /^Dashboards/ }).click();
    await views.getByRole('tab', { name: 'Chat' }).click();
    await views.getByRole('tab', { name: /^Connections/ }).click();
    await views.getByRole('tab', { name: 'Overview' }).click();
    await goTo(win, TITLES[0]!);
  }
  await conversationShown();
  const afterProject = await count(app, win);

  await win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' }).click();
  // Home opens on its Overview: the chat is its own tab.
  await win.getByRole('tablist', { name: 'Home view' }).getByRole('tab', { name: 'Chat' }).click();
  const homeBox = win.getByRole('textbox', { name: 'Message Home' });
  const homeStart = await count(app, win);
  for (let i = 0; i < 5; i++) {
    await homeBox.fill(`home ${i}`);
    await homeBox.press('Enter');
    await expect(win.getByText(`Done: home ${i}.`)).toBeVisible({ timeout: 20_000 });
  }
  const homeEnd = await count(app, win);
  await goTo(win, TITLES[0]!);
  await conversationShown();
  const afterHomeChat = await count(app, win);

  const report = {
    start,
    afterTurns,
    afterSwitches,
    afterHome,
    perTurn: (afterTurns.listeners - start.listeners) / N,
    perTurnConversationElements: (afterTurns.conversation - start.conversation) / N,
    perSwitchPair: (afterSwitches.listeners - afterTurns.listeners) / N,
    afterWakes,
    perWakeRound: (afterWakes.listeners - afterSwitches.listeners) / 5,
    afterInspected,
    inspectedStart,
    perInspectedWakeRound: (afterInspected.listeners - inspectedStart.listeners) / 5,
    perHomeTrip: (afterHome.listeners - afterInspected.listeners) / N,
    afterProject,
    perProjectTrip: (afterProject.listeners - afterHome.listeners) / N,
    homeStart,
    homeEnd,
    perHomeTurnOnScreen: (homeEnd.listeners - homeStart.listeners) / 5,
    afterHomeChat,
    leftAfterHomeChat: afterHomeChat.listeners - afterProject.listeners,
  };
  console.log(`[listeners] ${JSON.stringify(report)}`);
  writeFileSync(
    path.join(import.meta.dirname, '../test-results/window-listeners.json'),
    JSON.stringify(report, null, 2),
  );
  // A turn may add what its own messages need; moving around must add nothing that stays.
  expect(report.perTurn).toBeLessThanOrEqual(2);
  expect(report.perSwitchPair).toBeLessThanOrEqual(0.5);
  expect(report.perWakeRound).toBeLessThanOrEqual(1);
  expect(report.perInspectedWakeRound).toBeLessThanOrEqual(1);
  expect(report.perHomeTrip).toBeLessThanOrEqual(0.5);
  expect(report.perProjectTrip).toBeLessThanOrEqual(0.5);
  expect(report.leftAfterHomeChat).toBeLessThanOrEqual(5);
  await win.evaluate(() => localStorage.clear());
  await app.close();
});
