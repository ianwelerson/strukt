/**
 * The soak (D19.3): the packaged app on 4 spaces in real git repos for hours, with the scripted
 * fake agent answering in a loop, run commands printing, a terminal printing, switching spaces
 * and tabs, opening files, the project page and dashboards (refreshed by a read-only MCP server)
 * and Home turns. Every minute it samples memory, heaps, DOM counts, timers, open files and child
 * processes of each part, and the database; at the end it fits a growth rate to each series and
 * flags leaks. No AI tokens are spent. See docs/testing/performance.md.
 *
 *   pnpm soak [--minutes 480] [--sample-seconds 60] [--warmup-minutes 10] [--out dir] [--keep]
 *
 * Exits 1 when a leak is flagged or the app stopped answering.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import {
  editorFrame,
  QUIT_BUDGET_MS,
  quitApp,
  frameOf,
  goTo,
  installFrameProbe,
  launchApp,
  median,
  openTerminal,
  poolTimings,
  projectRow,
  showSidebar,
  takeFrameProbe,
  type Launched,
} from './app';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import {
  APP_SERVER_MARKER,
  CODE_RUN_LINE,
  createFixture,
  executablePath,
  fileName,
  touchSpace,
  type Fixture,
} from './fixture';
import { checkLeaks, LEAK_RULES, type LeakFinding } from './leaks';
import { listenerGrowth, TRACK_LISTENERS, type ListenerCount } from './listeners';
import { csvRow, takeSample, toCsv, type Sample } from './sample';

const { values: args } = parseArgs({
  options: {
    minutes: { type: 'string', default: '480' },
    'sample-seconds': { type: 'string', default: '60' },
    'warmup-minutes': { type: 'string' },
    out: { type: 'string' },
    keep: { type: 'boolean', default: false },
    // Tracks the window's listeners by target and source (perf/listeners.ts) in listeners.json.
    'trace-listeners': { type: 'boolean', default: false },
    // Checks an earlier run's samples.json again (with the current rules), without running.
    analyze: { type: 'string' },
  },
});
const minutes = Number(args.minutes);
const sampleMs = Number(args['sample-seconds']) * 1000;
/** The warm-up the leak checks skip: a sixth of the run, 2 to 10 minutes, unless given. */
const warmupFor = (runMinutes: number) =>
  Number(args['warmup-minutes'] ?? Math.min(10, Math.max(2, runMinutes / 6)));
const warmupMinutes = warmupFor(minutes);
const out =
  args.out ??
  path.join(import.meta.dirname, '../test-results', `soak-${new Date().toISOString().replace(/[:.]/g, '-')}`);

const log = (line: string) => console.log(`[soak ${new Date().toISOString().slice(11, 19)}] ${line}`);

if (args.analyze) {
  const dir = path.resolve(args.analyze);
  const samples = JSON.parse(readFileSync(path.join(dir, 'samples.json'), 'utf8')) as Sample[];
  const before = existsSync(path.join(dir, 'summary.json'))
    ? (JSON.parse(readFileSync(path.join(dir, 'summary.json'), 'utf8')) as { healthy?: boolean })
    : {};
  const ok = report(samples, {
    minutes: Math.round(samples.at(-1)?.t ?? 0),
    healthy: before.healthy ?? true,
    activity: samples.at(-1)?.activity ?? {},
    dir,
  });
  process.exit(ok ? 0 : 1);
}

if (!existsSync(executablePath)) {
  console.error('No packaged app. Build it first: STRUKT_E2E=1 pnpm --filter @strukt/desktop package');
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const errorsLog = path.join(out, 'errors.log');

const activity: Record<string, number> = {
  agentTurns: 0,
  homeTurns: 0,
  spaceSwitches: 0,
  wakes: 0,
  tabSwitches: 0,
  filesOpened: 0,
  projectPages: 0,
  dashboards: 0,
  dashboardsWithRows: 0,
  frameLoads: 0,
  mcpCalls: 0,
  mcpCallsFailed: 0,
  idleAtSend: 0,
  stuckTurns: 0,
  apiRefreshes: 0,
  apiRefreshesFailed: 0,
  engineChecksDuringFailures: 0,
  engineMissedDuringFailures: 0,
  // Today (D36.20): views opened, alerts, approved starts and how each ended.
  todayViews: 0,
  meetingPreps: 0,
  standups: 0,
  focusBlocks: 0,
  endOfDay: 0,
  todayAlerts: 0,
  todayStartsApproved: 0,
  todayStartsTwice: 0,
  calendarSyncFailed: 0,
  errors: 0,
};
/** The failures injected mid-run, and whether the integrations came back after. */
const injected = {
  serverKilledAt: null as number | null,
  apiDownAt: null as number | null,
  recovered: { mcp: false, api: false },
};
const recent = { tab: [] as number[], space: [] as number[], open: [] as number[] };

function fail(where: string, error: unknown) {
  activity.errors!++;
  // Playwright puts the locator it waited for on a later "waiting for" line: keep it.
  const lines = error instanceof Error ? error.message.split('\n') : [String(error)];
  const waiting = lines.find((l) => l.includes('waiting for'))?.trim();
  const message = waiting ? `${lines[0]} (${waiting})` : lines[0];
  appendFileSync(errorsLog, `${new Date().toISOString()} ${where}: ${message}\n`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The first space is the anchor: every other move comes back to it, so its editor never sleeps. */
const route = (i: number, n: number) => (i % 2 === 0 ? 0 : 1 + (Math.floor(i / 2) % (n - 1)));

async function startTerminal(launched: Launched, title: string) {
  const { win } = launched;
  const terminal = await openTerminal(win, title);
  await terminal.click();
  await win.keyboard.type('while true; do date; ls -la; sleep 1; done\n', { delay: 10 });
}

async function visit(launched: Launched, fx: Fixture, n: number, fresh: Set<string>) {
  const { win } = launched;
  const space = fx.spaces[n]!;
  const before = JSON.stringify((await poolTimings(win)).at(-1) ?? null);
  await goTo(win, space.title);
  activity.spaceSwitches!++;
  const workbench = frameOf(win, space.title);
  await workbench.getByRole('treeitem', { name: /file-01\.ts/ }).waitFor({ timeout: 60_000 });
  // The pool records the switch (or the wake) when the frame says it showed.
  for (let tries = 0; tries < 20; tries++) {
    const last = (await poolTimings(win)).at(-1);
    if (last && last.spaceId === space.id && JSON.stringify(last) !== before) {
      if (last.kind === 'switch') recent.space.push(last.ms);
      else if (last.kind === 'wake') activity.wakes!++;
      break;
    }
    await sleep(100);
  }
  const frame = await editorFrame(win, space.title);
  await installFrameProbe(frame);
  if (!fresh.has(space.id)) {
    // First time in this space: a few files open as tabs (they come back after a wake).
    for (let i = 1; i <= 5; i++) {
      await workbench.getByRole('treeitem', { name: new RegExp(fileName(i).replace('.', '\\.')) }).dblclick();
      activity.filesOpened!++;
    }
    fresh.add(space.id);
  }
  // Open one more file from the explorer (a preview), then go round the tabs.
  const pick = 6 + (activity.spaceSwitches! % 6);
  await workbench.getByRole('treeitem', { name: new RegExp(fileName(pick).replace('.', '\\.')) }).click();
  activity.filesOpened!++;
  await sleep(300);
  await workbench.locator('.editor-group-container.active .monaco-editor .view-lines').first().click();
  for (let i = 0; i < 4; i++) {
    await win.keyboard.press('Meta+Alt+ArrowRight');
    activity.tabSwitches!++;
    await sleep(250);
  }
  const probe = await takeFrameProbe(frame);
  recent.tab.push(...probe.tab);
  recent.open.push(...probe.open);
}

async function projectAndDashboards(launched: Launched, fx: Fixture, round: number) {
  const { win } = launched;
  const project = fx.projects[round % fx.projects.length]!;
  await showSidebar(win);
  await projectRow(win, project.name).click();
  await win.getByRole('heading', { level: 1, name: project.name }).waitFor({ timeout: 10_000 });
  activity.projectPages!++;
  await win.getByRole('tab', { name: /^Dashboards/ }).click();
  await dashboardShown(win);
  await sleep(2_000);
  await win.getByRole('tab', { name: 'Overview' }).click();
}

/**
 * The dashboard's widgets are drawn; rows come once a refresh ran (the engine skips refreshes
 * while memory is critical, so the soak counts those separately).
 */
async function dashboardShown(win: Launched['win']) {
  await win.locator('main [data-widget="latest"]').first().waitFor({ timeout: 15_000 });
  activity.dashboards!++;
  // Rows arrive a moment after the widgets are drawn: give them a few seconds before counting.
  const rows = await win
    .locator('main [data-widget="latest"] [role="cell"]')
    .first()
    .waitFor({ timeout: 5_000 })
    .then(
      () => true,
      () => false,
    );
  if (rows) activity.dashboardsWithRows!++;
}

async function homeTurn(launched: Launched, n: number) {
  const { win } = launched;
  await win
    .getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: /^Home(,|$)/ })
    .click();
  if (n % 2 === 0) {
    await win.getByRole('tab', { name: 'Chat' }).click();
    const box = win.getByRole('textbox', { name: 'Message Home' });
    await box.fill(`Soak check ${n}: what is running right now?\n${CODE_RUN_LINE}`);
    await win.keyboard.press('Enter');
    await win.getByText(`Done: Soak check ${n}`).first().waitFor({ timeout: 30_000 });
    activity.homeTurns!++;
  } else {
    await win.getByRole('tab', { name: 'Dashboards' }).click();
    await dashboardShown(win);
    await sleep(2_000);
  }
}

/** Spaces whose turn has run longer than this have stopped answering. */
const STUCK_TURN_MS = 5 * 60_000;
const stuck = new Set<string>();

/** Each space's AI keeps answering: a turn still running after five minutes is an error, once. */
async function checkAnswering(fx: Fixture, spaceId: string) {
  const t = (await fx.client.api.ai.timeline.query({ spaceId })) as {
    live: { status: string; startedAt: number | null };
  };
  const running = t.live.status !== 'idle' && t.live.startedAt !== null;
  if (running && Date.now() - t.live.startedAt! > STUCK_TURN_MS) {
    if (!stuck.has(spaceId))
      fail(
        'agent',
        new Error(
          `space ${spaceId} has answered nothing for ${Math.round((Date.now() - t.live.startedAt!) / 60_000)} min`,
        ),
      );
    stuck.add(spaceId);
    activity.stuckTurns = stuck.size;
  } else stuck.delete(spaceId);
  if (!running) activity.idleAtSend!++;
}

/** The engine side: each space's AI answers a message about every 45 s, after a file changed. */
async function agentLoop(fx: Fixture, until: number, stop: { done: boolean }) {
  let n = 0;
  while (!stop.done && Date.now() < until) {
    for (const space of fx.spaces) {
      if (stop.done) return;
      try {
        await checkAnswering(fx, space.id);
        touchSpace(space, n);
        await fx.client.api.ai.send.mutate({
          spaceId: space.id,
          text: `Soak turn ${n}: read the notes, tidy file-0${(n % 9) + 1}.ts and say what changed${
            n % 3 === 0 ? `\n${CODE_RUN_LINE}` : ''
          }`,
        });
        activity.agentTurns!++;
      } catch (error) {
        fail('agent', error);
      }
      await sleep(45_000 / fx.spaces.length);
    }
    n++;
  }
}

/**
 * MCP calls and the API source, every minute: a read-only MCP call through the builder's sample
 * (the path Home and the builder use) and a refresh of the Home dashboard on the API source.
 * Between 40% and 55% of the run the app-wide MCP server is killed and the API answers 503; the
 * engine must keep answering meanwhile, and both must work again after.
 */
async function integrationLoop(fx: Fixture, started: number, until: number, stop: { done: boolean }) {
  const api = () => fx.client.api;
  const mcpCall = () =>
    api().dashboardBuilder.sample.query({
      projectId: null,
      source: {
        server: 'app-builds',
        tool: 'list_builds',
        args: { limit: 5 },
        read: { from: 'text-json', path: '$.builds[*]' },
      },
    });
  const apiRefresh = async () => {
    const out = await api().dashboards.refresh.mutate({ dashboardId: 'home-api' });
    const w = Object.values(out.results)[0];
    if (!w || w.problem || w.error) throw new Error(w?.problem?.reason ?? w?.error ?? 'no result');
  };
  const failAt = started + (until - started) * 0.4;
  const recoverAt = started + (until - started) * 0.55;
  const downFile = path.join(fx.home, 'fake-api-down');
  while (!stop.done && Date.now() < until) {
    const now = Date.now();
    if (injected.serverKilledAt === null && now >= failAt) {
      try {
        const pids = execFileSync('pgrep', ['-f', APP_SERVER_MARKER], { encoding: 'utf8' })
          .trim()
          .split('\n');
        for (const pid of pids) process.kill(Number(pid), 'SIGKILL');
        injected.serverKilledAt = (now - started) / 60_000;
      } catch (error) {
        fail('kill MCP server', error);
      }
      writeFileSync(downFile, '');
      injected.apiDownAt = (now - started) / 60_000;
      log('injected: app MCP server killed, API source answering 503');
    }
    const failing = injected.apiDownAt !== null && now < recoverAt;
    if (injected.apiDownAt !== null && now >= recoverAt && existsSync(downFile)) {
      rmSync(downFile, { force: true });
      await api()
        .mcp.check.mutate({ id: 'app-builds' })
        .catch((e) => fail('check MCP server', e));
      log('recovered: API source answering, MCP server checked again');
    }
    if (failing) {
      // The engine keeps answering through the failures.
      activity.engineChecksDuringFailures!++;
      await api()
        .health.query()
        .catch(() => activity.engineMissedDuringFailures!++);
    }
    try {
      await mcpCall();
      activity.mcpCalls!++;
      if (injected.serverKilledAt !== null && !failing) injected.recovered.mcp = true;
    } catch (error) {
      activity.mcpCallsFailed!++;
      if (!failing) fail('mcp call', error);
    }
    try {
      await apiRefresh();
      activity.apiRefreshes!++;
      if (injected.apiDownAt !== null && !failing) injected.recovered.api = true;
    } catch (error) {
      activity.apiRefreshesFailed!++;
      if (!failing) fail('api source', error);
    }
    await sleep(failing ? 10_000 : 60_000);
  }
}

async function main() {
  log(`soak for ${minutes} min, a sample every ${sampleMs / 1000} s, warm-up ${warmupMinutes} min → ${out}`);
  const fx = await createFixture({ projects: 2, spaces: 4, files: 12, runEverySeconds: 1 });
  log(`data in ${fx.home}`);
  let launched: Launched | undefined;
  try {
    for (const space of fx.spaces)
      await fx.client.api.run.start.mutate({ spaceId: space.id }).catch((e) => fail('run', e));
    launched = await launchApp(fx, 'electron-soak');
    if (args['trace-listeners']) {
      // From the window's first script on: reload it with the tracker in place.
      await launched.app.context().addInitScript({ content: 'globalThis.__name ??= (f) => f;' });
      await launched.app.context().addInitScript(TRACK_LISTENERS);
      await launched.win.reload();
    }
    return await drive(fx, launched);
  } finally {
    if (launched) {
      // The quit must be prompt after hours of work (the run answers the quit question).
      const quit = await quitApp(launched).catch((e: unknown) => (fail('close', e), undefined));
      if (quit) log(`quit in ${quit.ms} ms${quit.asked ? ' (it asked about running work)' : ''}`);
      if (quit && (quit.killed || quit.ms > QUIT_BUDGET_MS))
        fail('quit', new Error(`quitting took ${quit.ms} ms: ${JSON.stringify(quit.steps)}`));
    }
    await fx.dispose({ keep: args.keep });
  }
}

async function drive(fx: Fixture, launched: Launched) {
  const { win } = launched;
  const stop = { done: false };
  const started = Date.now();
  const until = started + minutes * 60_000;
  const samples: Sample[] = [];
  const traced: ({ t: number } & ListenerCount)[] = [];
  let healthy = true;

  const sampler = (async () => {
    let next = started + Math.min(sampleMs, 60_000) / 2;
    while (!stop.done && Date.now() < until + 1_000) {
      await sleep(Math.max(0, next - Date.now()));
      next += sampleMs;
      try {
        const latency = {
          tabMs: median(recent.tab.splice(0)),
          spaceMs: median(recent.space.splice(0)),
          openMs: median(recent.open.splice(0)),
        };
        // Editors that loaded (first opens and wakes); warm switches must add none.
        activity.frameLoads = launched.frameEvents.filter((e) => e.milestone === 'script').length;
        const sample = await takeSample({
          t: (Date.now() - started) / 60_000,
          app: launched.app,
          win,
          client: fx.client,
          home: fx.home,
          anchorSpaceId: fx.spaces[0]!.id,
          latency,
          activity,
        });
        samples.push(sample);
        if (args['trace-listeners']) {
          const counted = await win
            .evaluate(() =>
              (window as unknown as { __listeners?: { count(): ListenerCount } }).__listeners?.count(),
            )
            .catch(() => undefined);
          if (counted) {
            traced.push({ t: sample.t, ...counted });
            const first = traced.find((x) => x.t >= warmupMinutes) ?? traced[0]!;
            writeFileSync(
              path.join(out, 'listeners.json'),
              JSON.stringify({ growth: listenerGrowth(first, counted, 40), samples: traced }, null, 1),
            );
          }
        }
        writeFileSync(path.join(out, 'samples.json'), JSON.stringify(samples));
        writeFileSync(path.join(out, 'samples.csv'), toCsv(samples.map(csvRow)));
        log(
          `t=${sample.t.toFixed(1)}m app ${sample.app.rssMb} MB (${sample.app.renderers} renderers), window heap ${sample.shell.heapMb} MB, ` +
            `engine ${sample.daemon.rssMb} MB heap ${sample.daemon.heapMb}, editor server ${sample.editor.rssMb} MB, ` +
            `db ${sample.store.dbMb} MB, Mac ${sample.mac.freePct}% free (${sample.mac.level}), tab ${latency.tabMs} ms, space ${latency.spaceMs} ms, errors ${activity.errors}`,
        );
      } catch (error) {
        fail('sample', error);
      }
    }
  })();

  await win.getByTestId('app').waitFor({ timeout: 30_000 });
  const fresh = new Set<string>();
  // Every editor loaded once, then the anchor's terminal starts printing.
  for (let n = fx.spaces.length - 1; n >= 0; n--)
    await visit(launched, fx, n, fresh).catch((e) => fail('first visit', e));
  await startTerminal(launched, fx.spaces[0]!.title).catch((e) => fail('terminal', e));
  const agents = agentLoop(fx, until, stop);
  const integrations = integrationLoop(fx, started, until, stop);
  const today = todayLoop(fx, started, until, stop);

  let i = 0;
  let consecutive = 0;
  while (Date.now() < until) {
    try {
      await visit(launched, fx, route(i, fx.spaces.length), fresh);
      if (i % 6 === 5) await projectAndDashboards(launched, fx, i);
      if (i % 9 === 8) await homeTurn(launched, i);
      consecutive = 0;
    } catch (error) {
      fail(`step ${i}`, error);
      await win.keyboard.press('Escape').catch(() => undefined);
      if (++consecutive >= 10) {
        log('the app stopped answering: ten steps in a row failed');
        healthy = false;
        break;
      }
    }
    i++;
    await sleep(3_000);
  }

  stop.done = true;
  await Promise.all([agents, sampler, integrations, today]);
  // Today: each approved start ran once, and about one alert per meeting while it ran.
  if (activity.todayStartsTwice) healthy = false;
  const meetings = Math.floor((until - started) / (20 * 60_000));
  if (activity.todayAlerts! > meetings + 3) healthy = false;
  // The engine answered through the injected failures, and both integrations came back.
  if (activity.engineMissedDuringFailures) healthy = false;
  if (injected.serverKilledAt !== null && !(injected.recovered.mcp && injected.recovered.api))
    healthy = false;

  return report(samples, { minutes, healthy, activity, dir: out, injected });
}

/**
 * Today busy the whole run (D36.20): the fake calendar (a meeting every 20 min) synced through
 * the real reader, a plan approved at the start, Today's views, a meeting's prep and the standup
 * read in turn, a 25 min focus every 2 hours, End the day at 90%. At 40% the calendar answers
 * 503, then a broken file, then 6 MB; by 55% it must read again.
 */
async function todayLoop(fx: Fixture, started: number, until: number, stop: { done: boolean }) {
  const api = () => fx.client.api;
  try {
    await api().features.set.mutate({ id: 'today', on: true });
    await api().calendar.add.mutate({ name: 'Soak', address: 'https://calendar.soak.test/soak.ics' });
    await api().calendar.sync.mutate();
    const plan = await api().today.approve.mutate({});
    activity.todayStartsApproved = plan.entries.filter((e: { kind: string }) => e.kind === 'start').length;
  } catch (error) {
    fail('today setup', error);
  }
  const span = until - started;
  const failures: [number, string][] = [
    [0.4, 'fake-calendar-down'],
    [0.45, 'fake-calendar-broken'],
    [0.5, 'fake-calendar-huge'],
  ];
  let n = 0;
  let lastFocus = started;
  let ended = false;
  while (!stop.done && Date.now() < until) {
    const at = (Date.now() - started) / span;
    for (const [when, file] of failures) {
      const p = path.join(fx.home, file);
      const on = at >= when && at < when + 0.05;
      if (on && !existsSync(p)) writeFileSync(p, '');
      if (!on && existsSync(p)) rmSync(p, { force: true });
    }
    try {
      if (n % 5 === 0) {
        await api().today.view.query();
        activity.todayViews!++;
      }
      if (n % 7 === 0) {
        const events = (await api().calendar.events.query({})) as { uid: string }[];
        if (events[0]) {
          await api().meetings.context.query({ uid: events[0].uid });
          activity.meetingPreps!++;
        }
      }
      if (n % 11 === 0) {
        await api().standup.draft.query({ format: 'plain' });
        activity.standups!++;
      }
      if (Date.now() - lastFocus >= 2 * 3_600_000) {
        lastFocus = Date.now();
        await api().focus.start.mutate({ minutes: 25 });
        activity.focusBlocks!++;
      }
      if (!ended && at >= 0.9) {
        ended = true;
        await api().day.sheet.query();
        await api().day.end.mutate({ spaces: [], next: null });
        activity.endOfDay!++;
      }
    } catch (error) {
      // The calendar failing on purpose shows as its own count, never as the engine failing.
      if (at >= 0.4 && at < 0.55) activity.calendarSyncFailed!++;
      else fail('today', error);
    }
    n++;
    await sleep(60_000);
  }
  // Counted from the database itself, read only: alerts shown and each queue item's starts.
  try {
    const conn = new DatabaseSync(path.join(fx.home, 'strukt.db'), { readOnly: true });
    try {
      const one = (sql: string) => Number((conn.prepare(sql).get() as { n?: number } | undefined)?.n ?? 0);
      activity.todayAlerts = one("SELECT COUNT(*) AS n FROM events WHERE type = 'meeting.alerted'");
      activity.todayStartsTwice = one(
        "SELECT COUNT(*) AS n FROM (SELECT subject_id FROM events WHERE type = 'queue.item_started' GROUP BY subject_id HAVING COUNT(*) > 1)",
      );
    } finally {
      conn.close();
    }
  } catch (error) {
    fail('today counts', error);
  }
}

/** Checks the samples for leaks and writes summary.json and summary.md next to them. */
function report(
  samples: Sample[],
  run: {
    minutes: number;
    healthy: boolean;
    activity: Record<string, number>;
    dir: string;
    injected?: typeof injected;
  },
): boolean {
  const warmupMinutes = warmupFor(run.minutes);
  const findings = checkLeaks(samples, LEAK_RULES, { warmupMinutes });
  const leaks = findings.filter((f) => f.leak);
  const first = samples[0];
  const last = samples.at(-1);
  const summary = {
    minutes: run.minutes,
    samples: samples.length,
    warmupMinutes,
    healthy: run.healthy,
    activity: run.activity,
    injected: run.injected ?? null,
    governorVsPs: last ? { groupsMb: last.governor?.groupsMb, psMb: last.governor?.psMb } : null,
    leaks: leaks.map((f) => f.metric),
    findings,
    rowsPerHour:
      first && last && last.t > first.t
        ? Object.fromEntries(
            Object.keys(last.store.rows).map((k) => [
              k,
              Math.round(((last.store.rows[k]! - (first.store.rows[k] ?? 0)) / (last.t - first.t)) * 60),
            ]),
          )
        : {},
  };
  writeFileSync(path.join(run.dir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(path.join(run.dir, 'summary.md'), markdown(summary, findings));
  log(
    `done: ${samples.length} samples, ${run.activity.errors ?? 0} errors, ${leaks.length ? `LEAKS: ${summary.leaks.join(', ')}` : 'no leaks flagged'}`,
  );
  log(`results in ${run.dir}`);
  return leaks.length === 0 && run.healthy;
}

function markdown(
  summary: {
    minutes: number;
    samples: number;
    activity: Record<string, number>;
    healthy: boolean;
    rowsPerHour: Record<string, number>;
    injected: typeof injected | null;
  },
  findings: LeakFinding[],
) {
  const rows = findings.map(
    (f) =>
      `| ${f.leak ? '**leak**' : f.known ? 'known' : 'ok'} | ${f.label} | ${f.first} → ${f.last} ${f.unit} | ${f.perHour} ${f.unit}/h | ${f.maxPerHour} ${f.unit}/h |${f.known ? ` ${f.known.perOccurrence} per ${f.known.per}: ${f.known.why}` : ''}`,
  );
  return [
    `# Soak: ${summary.minutes} minutes, ${summary.samples} samples`,
    '',
    summary.healthy
      ? 'The app answered to the end.'
      : '**The app stopped answering, or an integration did not come back.**',
    '',
    summary.injected?.serverKilledAt != null
      ? `Injected at ${summary.injected.serverKilledAt.toFixed(1)} min: the app MCP server killed and the API source answering 503. Came back: MCP ${summary.injected.recovered.mcp ? 'yes' : 'no'}, API ${summary.injected.recovered.api ? 'yes' : 'no'}.`
      : 'No failures injected (the run was too short).',
    '',
    `Activity: ${Object.entries(summary.activity)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}.`,
    '',
    `Rows added per hour: ${Object.entries(summary.rowsPerHour)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}.`,
    '',
    '| | What | First → last | Growth | Threshold | Known cause |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

main().then(
  (ok) => process.exit(ok ? 0 : 1),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
