/**
 * The feature sweep, run beside the soak: drives the packaged app (E2E build) on a demo home, in
 * rounds, until --minutes pass. Each round visits every main view, every tab and radio in
 * it, every Settings section in both themes, each space in Editor / AI / Overview with an AI
 * message (with a run_code call), the terminal, Home chat, the switcher under rapid switching,
 * and the CLI. Every page is checked for console errors, page errors and "undefined", "NaN" or
 * "[object Object]" in its text. Phase 0 (once) walks onboarding on a fresh home. Approval cards
 * a turn raises are answered with Allow once, as a person at the Mac would. See docs/testing/performance.md.
 *
 *   pnpm sweep --home <demo home> [--fresh <empty home>] [--minutes 360] [--rounds n] [--out dir]
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Page } from '@playwright/test';
import {
  closeApp,
  goTo,
  launchApp,
  nameShim,
  openTerminal,
  QUIT_BUDGET_MS,
  quitApp,
  type Launched,
} from './app';
import { launcher } from './fixture';

const { values: args } = parseArgs({
  options: {
    home: { type: 'string' },
    fresh: { type: 'string' },
    minutes: { type: 'string', default: '360' },
    out: { type: 'string' },
    rounds: { type: 'string' },
  },
});
const out = path.resolve(args.out ?? `./sweep-${Date.now()}`);
const shots = path.join(out, 'shots');
mkdirSync(shots, { recursive: true });
const logFile = path.join(out, 'sweep.log');
const findingsFile = path.join(out, 'findings.jsonl');
const log = (line: string) => {
  const l = `[${new Date().toISOString().slice(11, 19)}] ${line}`;
  console.log(l);
  appendFileSync(logFile, `${l}\n`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Finding {
  at: string;
  round: number;
  where: string;
  kind: 'console' | 'pageerror' | 'text' | 'step' | 'cli' | 'slow';
  detail: string;
}
const seen = new Map<string, number>();
const counts: Record<string, number> = {};
const tally = (k: string, n = 1) => (counts[k] = (counts[k] ?? 0) + n);
let round = 0;
let where = 'start';

function finding(kind: Finding['kind'], detail: string) {
  const key = `${kind}|${where.replace(/\d+/g, '#')}|${detail.slice(0, 160)}`;
  const n = (seen.get(key) ?? 0) + 1;
  seen.set(key, n);
  if (n > 3) return; // keep the file small: the count is in the summary
  const f: Finding = { at: new Date().toISOString(), round, where, kind, detail: detail.slice(0, 600) };
  appendFileSync(findingsFile, `${JSON.stringify(f)}\n`);
  log(`FINDING ${kind} @ ${where}: ${detail.slice(0, 200)}`);
}

function watch(win: Page) {
  win.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/\[strukt-editor\]|Download the React DevTools/.test(t)) return;
    finding('console', t);
  });
  win.on('pageerror', (e) => {
    // The top of the stack says where it came from: the name alone (e.g. "Canceled") rarely does.
    const at = (e.stack ?? '')
      .split('\n')
      .slice(1, 4)
      .map((l) => l.trim())
      .join(' | ');
    finding('pageerror', `${e.name}: ${e.message}${at ? ` (${at})` : ''}`);
  });
}

/** The visible text of the window (not the editor frames) has no leaked placeholders. */
async function checkText(win: Page) {
  const text = await win.evaluate(() => document.body.innerText).catch(() => '');
  for (const bad of [/\bundefined\b/, /\bNaN\b/, /\[object Object\]/, /\bnull\b(?= ?[·|,.)])/]) {
    const m = bad.exec(text);
    if (m) {
      const at = Math.max(0, m.index - 60);
      finding('text', `"${m[0]}" in: …${text.slice(at, m.index + 60).replace(/\s+/g, ' ')}…`);
    }
  }
}

async function shot(win: Page, name: string) {
  if (round > 1 && !name.startsWith('err')) return; // screenshots on the first round only
  await win
    .screenshot({
      path: path.join(shots, `${String(round).padStart(2, '0')}-${name.replace(/[^\w.-]+/g, '_')}.png`),
    })
    .catch(() => undefined);
}

/** One step: named, timed, failures recorded, never fatal. */
async function step(name: string, fn: () => Promise<void>, slowMs = 15_000) {
  where = name;
  const t0 = Date.now();
  try {
    await fn();
    tally('steps.ok');
  } catch (error) {
    tally('steps.failed');
    finding('step', error instanceof Error ? error.message.split('\n')[0]! : String(error));
  }
  const ms = Date.now() - t0;
  if (ms > slowMs) finding('slow', `${name} took ${ms} ms`);
}

const mainNav = (win: Page) => win.getByRole('navigation', { name: 'Main' });

/** The main views: the sidebar's view buttons (Home, Work, Code Review…), by index. */
const NAV_ITEMS = '[data-nav-view]';
/** Builds before data-nav-view: the view buttons by their names. */
const VIEW_NAME = /^(Home|Work|Code Review|Activity|Skills|MCP)\b/;
const navLocator = async (win: Page) => {
  const marked = mainNav(win).locator(NAV_ITEMS);
  return (await marked.count()) ? marked : mainNav(win).getByRole('button', { name: VIEW_NAME });
};
const navItem = async (win: Page, i: number) => (await navLocator(win)).nth(i);
async function navButtons(win: Page): Promise<string[]> {
  const names = await (
    await navLocator(win)
  )
    .evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()))
    .catch(() => [] as string[]);
  return names.slice(0, 10);
}

/** A view switch's option: the bar's tabs (Window v3) or a radio group's choice. */
const viewOption = (win: Page, name: string | RegExp) =>
  win.getByRole('tab', { name }).or(win.getByRole('radio', { name })).first();

async function clickRadios(win: Page, label: string) {
  // The view switch in the bar is tabs since Window v3; filters and choices stay radios.
  const radios = win.locator('main [role="radio"], [role="tablist"] [role="tab"]');
  const n = Math.min(await radios.count(), 12);
  for (let i = 0; i < n; i++) {
    // A tab can change the radios around it (Home's Dashboards has its own): skip one that left.
    if (i >= (await radios.count())) break;
    const r = radios.nth(i);
    const name = (
      (await r.getAttribute('aria-label', { timeout: 2_000 }).catch(() => null)) ??
      (await r.textContent({ timeout: 2_000 }).catch(() => null)) ??
      `#${i}`
    ).trim();
    await step(`${label} › ${name}`, async () => {
      if (!(await r.isVisible())) return;
      await r.click({ timeout: 5_000 });
      await sleep(900);
      await checkText(win);
      await shot(win, `${label}-${name}`);
      tally('tabs');
    });
  }
}

const cli = (home: string, a: string[]) =>
  execFileSync(launcher, a, {
    env: { ...process.env, STRUKT_HOME: home, STRUKT_DEMO: '1' },
    stdio: 'pipe',
    timeout: 60_000,
  }).toString();

// ---------- phase 0: onboarding on a fresh home ----------

async function onboarding(home: string) {
  log(`onboarding on ${home}`);
  const env = { ...process.env, STRUKT_HOME: home, STRUKT_DEMO: '1', STRUKT_FAKE_AGENT: '1' };
  const app = await launchApp({ home, env });
  watch(app.win);
  const { win } = app;
  try {
    await step('onboarding › open', async () => {
      await win
        .getByRole('heading', { name: /Welcome to Strukt|Set up Strukt/ })
        .first()
        .waitFor({ timeout: 60_000 });
      await shot(win, 'onboarding-0');
    });
    for (let i = 1; i <= 14; i++) {
      const done = await mainNav(win)
        .isVisible()
        .catch(() => false);
      const btn = win
        .getByRole('dialog')
        .getByRole('button', { name: /^(Skip.*|Not now|.*[Cc]ontinue|Get started|Finish|Open Home)$/ })
        .last();
      if (!(await btn.isVisible().catch(() => false))) {
        if (done) break;
        await sleep(1500);
        continue;
      }
      const label = ((await btn.textContent()) ?? '').trim();
      await step(`onboarding › step ${i} (${label})`, async () => {
        await checkText(win);
        await shot(win, `onboarding-${i}`);
        await btn.click({ timeout: 10_000 });
        await sleep(1500);
      });
      if (/Finish|Open Home/.test(label)) break;
    }
    await step('onboarding › reaches the app', async () => {
      await mainNav(win).waitFor({ timeout: 30_000 });
      await checkText(win);
      await shot(win, 'onboarding-end');
    });
  } finally {
    if (await closeApp(app)) log('onboarding: the app didn’t close within 20 s, so it was killed');
  }
}

// ---------- the rounds ----------

async function settingsSweep(win: Page) {
  await step('settings › open', async () => {
    await win.keyboard.press('Meta+Comma');
    await sleep(1200);
  });
  const sections = await win
    .locator(
      '[aria-label="Settings sections"] button, nav[aria-label*="Settings"] button, [role="tablist"] [role="tab"]',
    )
    .evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()).filter((t) => t && t.length < 30))
    .catch(() => [] as string[]);
  tally('settings.sections', sections.length);
  themes = THEMES;
  for (const [theme, name] of themes) {
    await step(`settings › theme ${theme}`, async () => {
      cli(homeB, ['editor', 'set-theme', '--name', name!]);
      await sleep(1500);
    });
    for (const s of sections) {
      await step(`settings › ${s} (${theme})`, async () => {
        await win
          .locator(
            '[aria-label="Settings sections"] button, nav[aria-label*="Settings"] button, [role="tablist"] [role="tab"]',
          )
          .filter({ hasText: new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
          .first()
          .click({ timeout: 5_000 });
        await sleep(700);
        await checkText(win);
        await shot(win, `settings-${theme}-${s}`);
      });
    }
  }
  await win.keyboard.press('Escape').catch(() => undefined);
}

let homeB = '';
/** [label, theme name]: dark first, then light, then back to dark at the end of each round. */
let themes: [string, string][] = [];
const THEMES: [string, string][] = [
  ['light', 'Light Modern'],
  ['dark', 'One Dark Pro Night Flat'],
];

const made: string[] = [];
/** A new space each round (the seeded ones' agent sessions are gone), and the round-before-last's archived. */
async function newSpace(win: Page): Promise<{ id: string; title: string } | null> {
  let created: { id: string; title: string } | null = null;
  await step(
    'space › create',
    async () => {
      const projects = JSON.parse(cli(homeB, ['projects', 'list', '--json'])) as { id: string }[];
      const title = `Sweep space ${round}`;
      created = JSON.parse(
        cli(homeB, [
          'spaces',
          'create',
          '--project-id',
          projects[round % projects.length]!.id,
          '--title',
          title,
          '--start',
          'blank',
          '--mode',
          'ai',
          '--json',
        ]),
      ) as { id: string; title: string };
      for (let i = 0; i < 120; i++) {
        const row = (
          JSON.parse(cli(homeB, ['spaces', 'list', '--json'])) as { id: string; status: string }[]
        ).find((x) => x.id === created!.id);
        if (row && row.status !== 'setting_up' && row.status !== 'new') break;
        await sleep(1000);
      }
      made.push(created.id);
      tally('spaces.created');
    },
    120_000,
  );
  if (made.length > 2) {
    const old = made.shift()!;
    await step(
      'space › archive',
      async () => {
        cli(homeB, ['spaces', 'archive', '--space-id', old]);
        tally('spaces.archived');
      },
      60_000,
    );
  }
  if (created) await step('space › open new', () => goTo(win, created!.title), 30_000);
  return created;
}

async function agentTurn(win: Page, space: { id: string; title: string }) {
  await step(
    `space ${space.title} › AI turn with run_code, edit and a question`,
    async () => {
      const ai = viewOption(win, /^AI/);
      if (await ai.isVisible().catch(() => false)) await ai.click();
      const box = win.locator('main textarea').last();
      await box.fill(
        `Sweep ${round}: edit README.md and summarize the space\ntool: run_code ${JSON.stringify({ code: "const hits = await strukt.search('list'); if (!hits.length) return 'no tools'; const [ns, t] = hits[0].path.split('.'); const r = await globalThis[ns][t]({}); return typeof r === 'string' ? r.slice(0, 200) : Object.keys(r ?? {});" })}`,
      );
      await win.keyboard.press('Enter');
      let answered = false;
      for (let i = 0; i < 40 && !answered; i++) {
        await sleep(1500);
        const t = JSON.parse(cli(homeB, ['ai', 'timeline', '--space-id', space.id, '--json'])) as {
          entries: { kind: string; name?: string; text?: string }[];
          live: { status: string };
        };
        const last = t.entries.at(-1);
        answered = t.live.status === 'idle' && last?.kind === 'assistant';
        if (!answered) answerCards(space.id);
        if (answered) {
          const code = t.entries
            .filter((e) => e.kind === 'tool_result')
            .map((e) => e.text ?? '')
            .find((x) => /Returned|code/.test(x));
          if (code && !/Returned/.test(code)) finding('step', `run_code in a space: ${code.slice(0, 200)}`);
          tally(code ? 'ai.codeRuns' : 'ai.noCodeRun');
        }
      }
      if (!answered) throw new Error('the AI turn got no answer within 60 s');
      await checkText(win);
      await shot(win, 'space-ai-turn');
      tally('ai.turns');
    },
    90_000,
  );
}

async function spacesSweep(win: Page, spaces: { id: string; title: string }[]) {
  for (const space of spaces.slice(0, 4)) {
    await step(`space ${space.title} › open`, () => goTo(win, space.title), 30_000);
    for (const mode of ['Editor', 'AI', 'Overview']) {
      await step(`space ${space.title} › ${mode}`, async () => {
        const radio = viewOption(win, new RegExp(`^${mode}`));
        if (await radio.isVisible().catch(() => false)) await radio.click({ timeout: 5_000 });
        await sleep(1500);
        await checkText(win);
        await shot(win, `space-${space.title}-${mode}`);
        tally(`space.${mode}`);
      });
    }
  }
  await step(
    'terminal',
    async () => {
      const editor = win.getByRole('tab', { name: /^Editor/ }).first();
      if (await editor.isVisible().catch(() => false)) await editor.click();
      await sleep(1500);
      // The space the sweep ended on: the last of the four it opened.
      const term = await openTerminal(win, spaces.slice(0, 4).at(-1)!.title);
      await term.click();
      await win.keyboard.type('echo sweep-$((1+1)); ls | head -3\n', { delay: 5 });
      await sleep(1500);
      await shot(win, 'terminal');
      tally('terminal');
    },
    30_000,
  );
}

async function stress(win: Page, spaces: { title: string }[]) {
  await step(
    'stress › rapid switching',
    async () => {
      for (let i = 0; i < 16; i++) {
        await goTo(win, spaces[i % spaces.length]!.title);
        tally('stress.switches');
      }
    },
    120_000,
  );
  await step(
    'stress › rapid views',
    async () => {
      const names = await navButtons(win);
      for (let i = 0; i < 20 && names.length; i++) {
        await (await navItem(win, i % names.length)).click({ timeout: 5_000 });
        await sleep(150);
        tally('stress.views');
      }
    },
    120_000,
  );
}

async function homeChat(win: Page) {
  await step(
    'home › chat',
    async () => {
      await mainNav(win).getByRole('button', { name: 'Home' }).first().click();
      const chat = viewOption(win, 'Chat');
      if (await chat.isVisible().catch(() => false)) await chat.click();
      if (round === 1) {
        // The seeded chapter's agent session is gone after the engine restart (finding): start fresh.
        await win
          .getByRole('button', { name: /New chapter/ })
          .first()
          .click({ timeout: 5_000 });
        await sleep(1500);
        const confirm = win
          .getByRole('dialog')
          .getByRole('button', { name: /New chapter|Start/ })
          .last();
        if (await confirm.isVisible().catch(() => false)) await confirm.click();
        await sleep(1500);
      }
      const box = win.locator('main textarea').last();
      await box.fill(
        `Sweep ${round}: what needs me?\ntool: run_code ${JSON.stringify({ code: "const hits = await strukt.search('list'); return hits.map((h) => h.path);" })}`,
      );
      await win.keyboard.press('Enter');
      await win.getByText(`Sweep ${round}: what needs me?`).first().waitFor({ timeout: 15_000 });
      await sleep(12_000);
      await checkText(win);
      await shot(win, 'home-chat');
      tally('home.turns');
    },
    45_000,
  );
}

/**
 * Today (D36.20): Home's Today in both themes, a meeting's prep, the standup and End the day,
 * opened the way a person would, with the same checks (no console or page errors, no undefined,
 * NaN or [object Object]). Nothing is approved, created or sent.
 */
async function todaySweep(win: Page) {
  await step('home › today', async () => {
    await mainNav(win).getByRole('button', { name: 'Home' }).first().click();
    const overview = viewOption(win, 'Overview');
    if (await overview.isVisible().catch(() => false)) await overview.click();
    await win.getByRole('region', { name: 'Welcome', exact: true }).waitFor({ timeout: 10_000 });
    await checkText(win);
    await shot(win, 'home-today');
    tally('today.views');
  });
  for (const [name, button] of [
    ['standup', 'Standup'],
    ['end the day', 'End the day'],
  ] as const) {
    await step(`today › ${name}`, async () => {
      await win.getByRole('main').getByRole('button', { name: button, exact: true }).first().click();
      await win.getByRole('dialog').first().waitFor({ timeout: 10_000 });
      await sleep(800);
      await checkText(win);
      await shot(win, `today-${name.replace(/ /g, '-')}`);
      await win.keyboard.press('Escape');
      tally('today.dialogs');
    });
  }
  await step('today › meeting prep', async () => {
    const prep = win.getByRole('button', { name: 'Prep' }).first();
    if (!(await prep.isVisible().catch(() => false))) return;
    await prep.click();
    await win.getByRole('dialog').first().waitFor({ timeout: 10_000 });
    await checkText(win);
    await shot(win, 'today-meeting');
    await win.keyboard.press('Escape');
    tally('today.dialogs');
  });
}

/** Answers the space's open approval cards with Allow once, the way a person would. */
function answerCards(spaceId: string) {
  const cards = JSON.parse(cli(homeB, ['inbox', 'list', '--space-id', spaceId, '--json'])) as {
    id: string;
    kind?: string;
  }[];
  for (const card of cards.filter((c) => c.kind === 'approval')) {
    cli(homeB, ['inbox', 'answer', '--card-id', card.id, '--allow', '--no-always']);
    tally('ai.approvalsAnswered');
  }
}

function cliSweep(home: string) {
  for (const a of [
    ['status'],
    ['spaces', 'list'],
    ['projects', 'list'],
    ['mcp', 'list'],
    ['settings', 'get'],
    ['diagnostics', 'status'],
    ['diagnostics', 'summary', '--since', '30m'],
    ['work', 'board'],
    ['editor', 'theme'],
    ['today', 'show'],
    ['calendar', 'list'],
    ['standup', 'draft'],
    ['day', 'sheet'],
  ]) {
    where = `cli › ${a.join(' ')}`;
    try {
      const text = cli(home, a);
      if (/\bundefined\b|NaN|\[object Object\]/.test(text))
        finding('cli', `odd output: ${text.slice(0, 300)}`);
      tally('cli.ok');
    } catch (error) {
      tally('cli.failed');
      const e = error as { stderr?: Buffer; message: string };
      finding('cli', `${a.join(' ')}: ${(e.stderr?.toString() || e.message).split('\n')[0]}`);
    }
  }
}

async function main() {
  const minutes = Number(args.minutes);
  const until = Date.now() + minutes * 60_000;
  if (args.fresh) await onboarding(path.resolve(args.fresh));
  if (!args.home) return;
  homeB = path.resolve(args.home);
  const env = { ...process.env, STRUKT_HOME: homeB, STRUKT_DEMO: '1' };
  cli(homeB, ['settings', 'set', '--key', 'ai.codeMode', '--value', 'all']);
  cli(homeB, ['settings', 'set', '--key', 'diagnostics.record', '--value', 'true']);
  // Today on, so its screens are in every round (D36.20).
  cli(homeB, ['features', 'set', '--id', 'today', '--on']);
  let launched: Launched = await launchApp({ home: homeB, env });
  await nameShim(launched.win);
  watch(launched.win);
  const maxRounds = Number(args.rounds ?? Infinity);
  while (Date.now() < until && round < maxRounds) {
    round++;
    log(`round ${round} starts`);
    const { win } = launched;
    // A dialog that opened while the round waited (Welcome back after a while away, a card's
    // dialog) hides the window behind it: name it, then close it as a person would.
    for (let i = 0; i < 3; i++) {
      const dialog = win.getByRole('dialog').first();
      if (!(await dialog.isVisible().catch(() => false))) break;
      const name =
        (await dialog.getAttribute('aria-label').catch(() => null)) ??
        (await dialog.textContent().catch(() => ''))?.slice(0, 60);
      log(`round ${round}: closing an open dialog (${name})`);
      await win.keyboard.press('Escape').catch(() => undefined);
      await sleep(500);
    }
    try {
      await mainNav(win).waitFor({ timeout: 60_000 });
    } catch {
      finding('step', 'the window lost its main navigation; relaunching');
      await closeApp(launched);
      launched = await launchApp({ home: homeB, env });
      watch(launched.win);
      continue;
    }
    const spaces = JSON.parse(cli(homeB, ['spaces', 'list', '--json'])) as {
      id: string;
      title: string;
      status: string;
    }[];
    const open = spaces.filter((s) => !/archived/.test(s.status));
    tally('rounds');
    const navNames = await navButtons(win);
    for (const [i, name] of navNames.entries()) {
      await step(`view ${name}`, async () => {
        await (await navItem(win, i)).click({ timeout: 5_000 });
        await sleep(1200);
        await checkText(win);
        await shot(win, `view-${name}`);
        tally('views');
      });
      await clickRadios(win, `view ${name}`);
    }
    await settingsSweep(win);
    await homeChat(win);
    await todaySweep(win);
    await spacesSweep(win, open);
    const fresh = await newSpace(win);
    if (fresh) await agentTurn(win, fresh);
    // Read the spaces again: this round may have archived one since the list above.
    const stillOpen = (JSON.parse(cli(homeB, ['spaces', 'list', '--json'])) as typeof spaces).filter(
      (s) => !/archived/.test(s.status),
    );
    await stress(win, stillOpen.slice(0, 6));
    cliSweep(homeB);
    writeFileSync(
      path.join(out, 'counts.json'),
      JSON.stringify({ round, counts, distinct: seen.size }, null, 2),
    );
    log(`round ${round} done: ${JSON.stringify(counts)}`);
    // Rounds every ~15 min; the app idles in between, as a person would leave it.
    if (round >= maxRounds) break;
    const next = Date.now() + 10 * 60_000;
    while (Date.now() < Math.min(next, until)) await sleep(15_000);
  }
  // With work still running the app asks before it quits; the run answers "Keep working" (an
  // unanswered question is what had the app killed after 20 s, or waiting 16 hours without a
  // limit). The quit itself must be prompt.
  where = 'quit';
  const quit = await quitApp(launched);
  log(
    `quit in ${quit.ms} ms${quit.asked ? ' (it asked about running work)' : ''}${quit.killed ? ', killed' : ''}`,
  );
  tally('quit.ms', quit.ms);
  if (quit.killed || quit.ms > QUIT_BUDGET_MS)
    finding('slow', `quitting took ${quit.ms} ms: ${JSON.stringify(quit.steps)}`);
  const summary = { rounds: round, counts, findings: [...seen.entries()].map(([k, n]) => ({ k, n })) };
  writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
  log('sweep finished');
}

main().then(
  // Exit even if Playwright or a child process left a handle open.
  () => process.exit(counts['steps.failed'] ? 1 : 0),
  (e: unknown) => {
    log(`FATAL ${e instanceof Error ? e.stack : String(e)}`);
    process.exit(1);
  },
);
