// The Orca soak for Today (D36.13): a long run of the Strukt plugin in Orca on a test repo,
// with Today busy the whole time. A meeting every 20 minutes (15 long) from a fixture calendar that
// changes every 10 minutes, gh answers from fixtures, and the plugin's own data sampled every
// minute: the worker's memory, its database size and keys, alerts shown and workspaces started.
//
// Development builds of the plugin read the fixtures from STRUKT_SOAK_DIR, so nothing reaches a
// calendar service or GitHub. Release builds compile that path out.
//
// Usage: pnpm orca:soak --repo <path to a test repo with soak in its name> [--hours 4]
//   Quit Orca first. The script opens it with the fixture folder set, and leaves it open after.
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const hours = Number(arg('hours', '4'));
const repoArg = arg('repo', '');
if (!repoArg) {
  console.error('Name the test repo: pnpm orca:soak --repo <path>. Its folder name must contain soak.');
  process.exit(1);
}
const repo = repoArg.replace(/^~/, homedir());
const ORCA_APP = process.env.ORCA_APP ?? '/Applications/Orca.app';

// The soak runs only on a test repo, never a real work repo.
if (!basename(repo).includes('soak')) {
  console.error(`The soak runs only on a test repo with soak in its folder name, not ${repo}.`);
  process.exit(1);
}
if (!existsSync(repo)) {
  console.error(`${repo} isn't there. Clone a test repo first.`);
  process.exit(1);
}
if (!existsSync(ORCA_APP)) {
  console.error(`Orca isn't at ${ORCA_APP}. Set ORCA_APP.`);
  process.exit(1);
}
if (spawnSync('pgrep', ['-x', 'Orca']).status === 0) {
  console.error('Quit Orca first. The soak opens it with its fixture folder set.');
  process.exit(1);
}

const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const out = join(root, '.work', 'today', `orca-soak-${stamp}`);
const fixtures = join(out, 'fixtures');
mkdirSync(fixtures, { recursive: true });
const from = join(root, 'plugins/orca/testing/acme-shop/today');
for (const f of readdirSync(from)) if (f !== 'README.md') copyFileSync(join(from, f), join(fixtures, f));

const MEETING_EVERY = 20 * 60_000;
const MEETING_LENGTH = 15 * 60_000;
const start = Date.now();
const end = start + hours * 3_600_000;

/** The calendar: a meeting every 20 min. Each rewrite moves one, cancels one and adds one. */
function writeCalendar(round) {
  const t0 = Math.ceil(start / MEETING_EVERY) * MEETING_EVERY;
  const stampOf = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Strukt soak//EN'];
  for (let i = 0; t0 + i * MEETING_EVERY < end + 3_600_000; i++) {
    let s = t0 + i * MEETING_EVERY;
    const cancelled = i === round % 7 && round > 0;
    if (i === (round + 3) % 11 && round > 0) s += 5 * 60_000; // moved
    lines.push(
      'BEGIN:VEVENT',
      `UID:soak-${i}`,
      `DTSTART:${stampOf(s)}`,
      `DTEND:${stampOf(s + MEETING_LENGTH)}`,
      `SUMMARY:Soak meeting ${i} SHOP-7`,
      'LOCATION:https://meet.google.com/soak-soak-soak',
      ...(cancelled ? ['STATUS:CANCELLED'] : []),
      'END:VEVENT',
    );
  }
  lines.push(
    `BEGIN:VEVENT`,
    `UID:soak-extra-${round}`,
    `DTSTART:${stampOf(start + round * 600_000 + 7 * 60_000)}`,
    `DURATION:PT10M`,
    `SUMMARY:Added ${round}`,
    'END:VEVENT',
  );
  lines.push('END:VCALENDAR');
  writeFileSync(join(fixtures, 'calendar.ics'), lines.join('\r\n'));
}
writeCalendar(0);

const data = join(homedir(), 'Library', 'Application Support', 'strukt-orca', 'strukt');
// Orca doesn't pass its environment to plugin workers: a development build reads the fixture
// folder from this file instead, and the soak removes it when it ends.
mkdirSync(data, { recursive: true });
const soakMarker = join(data, 'soak-dir');
writeFileSync(soakMarker, fixtures);
for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, () => {
    rmSync(soakMarker, { force: true });
    process.exit(130);
  });
const env = ['--env', `STRUKT_SOAK_DIR=${fixtures}`];
console.log(`Opening Orca with the soak's fixtures in ${fixtures}.`);
spawnSync('open', ['-a', ORCA_APP, ...env, '--args'], { stdio: 'inherit' });
console.log(
  `Turn on Today in Settings, Plugins, Strukt, add any calendar address (it reads the fixture), and approve the plan. Samples go to ${out}/samples.jsonl.`,
);

const sizeOf = (dir) => {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    const s = statSync(p);
    n += s.isDirectory() ? sizeOf(p) : s.size;
  }
  return n;
};

/** The Strukt worker's memory: the plugin host process that holds the plugin's database open. */
function workerRss() {
  const r = spawnSync('ps', ['-axo', 'pid=,rss=,command='], { encoding: 'utf8' });
  const hosts = r.stdout
    .split('\n')
    .filter((l) => l.includes('plugin-host-entry') || l.includes('/strukt/dist/worker.mjs'))
    .map((l) => l.trim().split(/\s+/));
  for (const [pid, rss] of hosts) {
    const files = spawnSync('lsof', ['-Fn', '-p', pid], { encoding: 'utf8' }).stdout ?? '';
    if (files.includes(join(data, 'engine.db'))) return Number(rss) * 1024;
  }
  return null;
}

function counts() {
  const file = join(data, 'engine.db');
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const one = (sql, ...p) => Number(db.prepare(sql).get(...p)?.n ?? 0);
    return {
      alerts: one("SELECT COUNT(*) AS n FROM events WHERE type = 'meeting.alerted'"),
      undelivered: one(
        "SELECT COUNT(*) AS n FROM events WHERE type = 'meeting.alerted' AND data LIKE '%\"delivered\":false%'",
      ),
      started: one("SELECT COUNT(*) AS n FROM events WHERE type = 'queue.item_started'"),
      startedTwice: one(
        "SELECT COUNT(*) AS n FROM (SELECT subject FROM events WHERE type = 'queue.item_started' GROUP BY subject HAVING COUNT(*) > 1)",
      ),
      kvKeys: one("SELECT COUNT(*) AS n FROM kv WHERE key LIKE 'today.%'"),
    };
  } finally {
    db.close();
  }
}

let round = 0;
const samples = [];
const tick = () => {
  const now = Date.now();
  if (now - start >= (round + 1) * 600_000) writeCalendar(++round);
  const s = { at: now, rss: workerRss(), dataBytes: sizeOf(data), ...counts() };
  samples.push(s);
  appendFileSync(join(out, 'samples.jsonl'), `${JSON.stringify(s)}\n`);
  if (now >= end) finish();
};

function finish() {
  clearInterval(timer);
  rmSync(soakMarker, { force: true });
  const rss = samples.map((s) => s.rss).filter((x) => typeof x === 'number');
  const warm = rss.slice(Math.floor(rss.length / 4));
  const half = Math.floor(warm.length / 2);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  const growth = half
    ? (mean(warm.slice(half)) - mean(warm.slice(0, half))) / Math.max(1, mean(warm.slice(0, half)))
    : 0;
  const last = samples.at(-1) ?? {};
  // The regular meetings, plus the one each calendar rewrite adds ("Added N") that starts in time.
  let added = 0;
  for (let r = 0; r <= round; r++) if (start + r * 600_000 + 7 * 60_000 < end) added++;
  const meetings = Math.floor((end - start) / MEETING_EVERY) + added;
  const checks = [
    ['Worker memory flat after warm-up (under 15% growth)', growth < 0.15, `${Math.round(growth * 100)}%`],
    ['Today keys bounded (under 200)', (last.kvKeys ?? 0) < 200, String(last.kvKeys)],
    [
      'About one alert per meeting',
      Math.abs((last.alerts ?? 0) - meetings) <= 3,
      `${last.alerts} alerts, ${meetings} meetings`,
    ],
    ['No start ran twice', (last.startedTwice ?? 0) === 0, String(last.startedTwice)],
  ];
  const lines = [
    `# Orca soak, ${hours} h`,
    '',
    `From ${new Date(start).toISOString()} to ${new Date().toISOString()}. ${samples.length} samples.`,
    '',
    '| Check | Pass | Value |',
    '| --- | --- | --- |',
    ...checks.map(([c, ok, v]) => `| ${c} | ${ok ? 'yes' : 'no'} | ${v} |`),
    '',
    'Open the board and every tab once more, and look for errors in Orca’s plugin log before calling it passed.',
  ];
  writeFileSync(join(out, 'summary.md'), lines.join('\n'));
  console.log(lines.join('\n'));
  process.exit(checks.every((c) => c[1]) ? 0 : 1);
}

const timer = setInterval(tick, 60_000);
tick();
