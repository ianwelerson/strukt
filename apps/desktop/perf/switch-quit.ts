/**
 * A focused run for two findings of the 23 November soak: space switches that crept from 30 to
 * 93 ms after the editors reloaded, and a quit that didn't finish in 20 s. See
 * docs/testing/performance.md.
 *
 *   pnpm perf:switch-quit [--switches 40] [--aged-ms 60] [--out dir]
 *
 * 1. Loads four spaces' editors and switches between two warm ones, reading the pool's switch
 *    timings and each process's clock offset (wall clock against its own monotonic clock).
 * 2. Ages the window's clock by `--aged-ms` (what a window renderer drifts in a few hours) and
 *    switches again: a switch time read across two processes' clocks moves by that much.
 * 3. Wakes editors in turn, then quits with work running and times each step of the quit. The
 *    quit question is answered "Keep working" as a person would; the run records that it asked.
 *
 * Exits 1 when the aged switches are slower than the fresh ones by more than half the age, or
 * when the quit took longer than 5 s.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Page } from '@playwright/test';
import {
  closeApp,
  editorFrame,
  QUIT_BUDGET_MS,
  quitApp,
  type Quit,
  frameOf,
  goTo,
  launchApp,
  nameShim,
  poolTimings,
  summary,
  type Launched,
} from './app';
import { createFixture, executablePath, type Fixture } from './fixture';
import { existsSync } from 'node:fs';

const { values: args } = parseArgs({
  options: {
    switches: { type: 'string', default: '40' },
    'aged-ms': { type: 'string', default: '60' },
    wakes: { type: 'string', default: '12' },
    out: { type: 'string' },
    // Quit only, on this data folder.
    home: { type: 'string' },
    'settle-seconds': { type: 'string', default: '10' },
    answer: { type: 'boolean', default: true },
  },
  allowNegative: true,
});
const switches = Number(args.switches);
const agedMs = Number(args['aged-ms']);
const wakes = Number(args.wakes);
const out =
  args.out ??
  path.join(
    import.meta.dirname,
    '../test-results',
    `switch-quit-${new Date().toISOString().replace(/[:.]/g, '-')}`,
  );
const log = (line: string) => console.log(`[switch-quit ${new Date().toISOString().slice(11, 19)}] ${line}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wall clock minus the process's own monotonic wall time: how far its clock has drifted. */
const OFFSET = 'Date.now() - (performance.timeOrigin + performance.now())';

async function show(win: Page, fx: Fixture, n: number): Promise<{ kind: string; ms: number } | undefined> {
  const space = fx.spaces[n]!;
  const before = JSON.stringify((await poolTimings(win)).at(-1) ?? null);
  await goTo(win, space.title);
  await frameOf(win, space.title)
    .getByRole('treeitem', { name: /file-01\.ts/ })
    .waitFor({ timeout: 60_000 });
  for (let tries = 0; tries < 50; tries++) {
    const last = (await poolTimings(win)).at(-1);
    if (last && last.spaceId === space.id && JSON.stringify(last) !== before) return last;
    await sleep(100);
  }
  return undefined;
}

async function switchRound(win: Page, fx: Fixture, label: string): Promise<number[]> {
  const ms: number[] = [];
  for (let i = 0; i < switches; i++) {
    const t = await show(win, fx, i % 2);
    if (t?.kind === 'switch') ms.push(t.ms);
    await sleep(150);
  }
  const s = summary(ms);
  log(`${label}: ${s.n} switches, median ${s.median} ms, p95 ${s.p95}, max ${s.max}`);
  return ms;
}

async function offsets(win: Page, fx: Fixture): Promise<Record<string, number>> {
  const result: Record<string, number> = { window: Math.round((await win.evaluate(OFFSET)) as number) };
  for (const space of fx.spaces.slice(0, 2)) {
    const frame = await editorFrame(win, space.title).catch(() => undefined);
    if (frame) result[space.title] = Math.round((await frame.evaluate(OFFSET)) as number);
  }
  return result;
}

async function timeQuit(launched: Launched, answer = true): Promise<Quit> {
  const quit = await quitApp(launched, { answer });
  log(`quit: ${quit.ms} ms${quit.killed ? ' (killed)' : ''}, ${JSON.stringify(quit.steps)}`);
  return quit;
}

/** Quit only, on an existing data folder (the sweep's demo workspace, say). */
async function quitOnly(home: string): Promise<never> {
  const env = { ...process.env, STRUKT_HOME: home, STRUKT_DEMO: '1' };
  const launched = await launchApp({ home, env });
  await launched.win.getByRole('navigation', { name: 'Main' }).waitFor({ timeout: 60_000 });
  await sleep(Number(args['settle-seconds']) * 1000);
  const quit = await timeQuit(launched, args.answer);
  process.exit(quit.ms > QUIT_BUDGET_MS ? 1 : 0);
}

async function main() {
  if (args.home) await quitOnly(path.resolve(args.home));
  if (!existsSync(executablePath)) {
    console.error('No packaged app. Build it first: STRUKT_E2E=1 pnpm --filter @strukt/desktop package');
    process.exit(2);
  }
  mkdirSync(out, { recursive: true });
  const fx = await createFixture({ projects: 2, spaces: 4, files: 12, runEverySeconds: 1 });
  log(`data in ${fx.home}`);
  const result: Record<string, unknown> = {};
  let launched: Launched | undefined;
  try {
    // Run commands going, so quitting finds work running (the quit question).
    for (const space of fx.spaces) await fx.client.api.run.start.mutate({ spaceId: space.id });
    launched = await launchApp(fx, 'electron-switch-quit');
    const { win } = launched;
    await nameShim(win);
    for (const n of [0, 1]) await show(win, fx, n);
    await sleep(3_000);

    result.offsetsFresh = await offsets(win, fx);
    const fresh = await switchRound(win, fx, 'fresh window');

    // A window renderer that has run for hours: its timeOrigin-based clock lags the wall clock.
    await win.evaluate(
      `Object.defineProperty(performance, 'timeOrigin', { value: performance.timeOrigin - ${agedMs}, configurable: true })`,
    );
    result.offsetsAged = await offsets(win, fx);
    const aged = await switchRound(win, fx, `window clock aged ${agedMs} ms`);
    result.switches = { fresh: summary(fresh), aged: summary(aged) };

    // Wakes: four spaces, the first always coming back, as the soak does.
    for (let i = 0; i < wakes; i++) await show(win, fx, i % 2 === 0 ? 0 : 1 + (Math.floor(i / 2) % 3));
    await show(win, fx, 0);

    // An AI turn in each space, finished before the quit, as after a working session.
    for (const space of fx.spaces)
      await fx.client.api.ai.send.mutate({ spaceId: space.id, text: 'Tidy file-01.ts and say what changed' });
    for (let tries = 0; tries < 60; tries++) {
      const live = await Promise.all(
        fx.spaces.map(
          async (s) =>
            ((await fx.client.api.ai.timeline.query({ spaceId: s.id })) as { live: { status: string } }).live
              .status,
        ),
      );
      if (live.every((s) => s === 'idle')) break;
      await sleep(500);
    }
    const health = (await fx.client.api.health.query()) as { runningWork: boolean };
    result.activeWorkAtQuit = health.runningWork;
    log(`work running at quit: ${health.runningWork}`);

    result.quit = await timeQuit(launched);
    launched = undefined;
  } finally {
    if (launched) await closeApp(launched);
    await fx.dispose();
  }
  writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
  log(`result in ${out}`);
  const sw = result.switches as { fresh: { median: number }; aged: { median: number } };
  const quit = result.quit as { ms: number };
  const drifted = sw.aged.median - sw.fresh.median > agedMs / 2;
  if (drifted)
    log(`FAIL: switches read ${sw.aged.median - sw.fresh.median} ms slower on an aged window clock`);
  if (quit.ms > QUIT_BUDGET_MS) log(`FAIL: quit took ${quit.ms} ms`);
  process.exit(drifted || quit.ms > QUIT_BUDGET_MS ? 1 : 0);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
