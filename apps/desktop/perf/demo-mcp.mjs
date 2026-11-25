#!/usr/bin/env node
// A read-only MCP server over stdio for demo mode (`pnpm demo:seed`): a small team's production
// numbers (deploys, errors, signups, monitors, CI, incidents, revenue) for dashboards to show.
// The numbers are made up but steady: the same day gives the same series, with a little movement
// between refreshes. No dependencies and no network: newline-delimited JSON-RPC on stdio.
import { createInterface } from 'node:readline';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BASE = 'https://ops.harbor.example';
const now = () => Date.now();
const iso = (t) => new Date(t).toISOString();
const day0 = () => Math.floor(now() / DAY) * DAY;
// A steady pseudo-random number in [0, 1) for a seed.
const rand = (seed) => {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
};
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

const PEOPLE = ['maya-okafor', 'jonas-weber', 'lena-martins', 'priya-raman', 'tomasz-kowalski', 'you'];
const SHIPPED = [
  'Stream the prospects export',
  'Fix accent-insensitive search',
  'SameSite on the session cookie',
  'Invite teammates from the board',
  'Typo in the invite email',
  'Faster board render with many cards',
  'Pricing page copy',
  'Upgrade the HTTP framework',
  'Paginate prospect notes',
  'Waitlist form validation',
  'Board column limits',
  'Retry failed webhook deliveries',
];

function deploys(limit = 20, app) {
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const t = now() - i * 5.5 * HOUR - rand(i) * HOUR;
    const a = app ?? (rand(i + 7) > 0.45 ? 'web' : 'api');
    const failed = i === 3 || i === 17;
    rows.push({
      id: `dpl-${1840 - i}`,
      title: SHIPPED[i % SHIPPED.length],
      app: a,
      env: i % 4 === 0 ? 'staging' : 'production',
      state: i === 0 ? 'building' : failed ? 'failed' : 'ready',
      branch: 'main',
      commit: (0x9f3a1c + i * 4099).toString(16).slice(0, 7),
      author: PEOPLE[i % PEOPLE.length],
      minutes: round(2 + rand(i + 3) * 4, 1),
      duration: Math.round((2 + rand(i + 3) * 4) * MIN),
      time: iso(t),
      url: `${BASE}/deploys/dpl-${1840 - i}`,
    });
  }
  return rows.filter((r) => !app || r.app === app).slice(0, limit);
}

function errorRate(days = 7) {
  const rows = [];
  const hours = Math.min(days, 30) * 24;
  for (let h = hours - 1; h >= 0; h -= 3) {
    const t = now() - h * HOUR;
    const spike = h > 50 && h < 58 ? 1.4 : 0;
    rows.push({
      time: iso(t),
      web: round(0.18 + rand(h) * 0.22 + spike * 0.6),
      api: round(0.31 + rand(h + 999) * 0.3 + spike),
    });
  }
  return rows;
}

function latency(days = 7) {
  const rows = [];
  for (let h = days * 24 - 1; h >= 0; h -= 3) {
    const busy = Math.sin(((h % 24) / 24) * Math.PI * 2) * 40;
    rows.push({
      time: iso(now() - h * HOUR),
      p50: Math.round(92 + busy / 2 + rand(h) * 10),
      p95: Math.round(290 + busy + rand(h + 5) * 70),
    });
  }
  return rows;
}

function signups(days = 14) {
  const rows = [];
  for (let d = days - 1; d >= 0; d--) {
    const t = day0() - d * DAY;
    const weekend = [0, 6].includes(new Date(t).getUTCDay());
    const growth = (days - d) * 3;
    rows.push({
      day: iso(t),
      signups: Math.round((weekend ? 40 : 95) + growth + rand(d) * 30),
      waitlist: Math.round((weekend ? 120 : 260) + growth * 4 + rand(d + 50) * 90),
      activated: Math.round((weekend ? 18 : 52) + growth / 2 + rand(d + 9) * 15),
    });
  }
  return rows;
}

function monitors() {
  return [
    { name: 'app.harbor.example', state: 'up', uptime: 99.98, url: `${BASE}/monitors/app` },
    { name: 'api.harbor.example', state: 'up', uptime: 99.95, url: `${BASE}/monitors/api` },
    { name: 'Waitlist form', state: 'up', uptime: 100, url: `${BASE}/monitors/waitlist` },
    { name: 'Email delivery', state: 'degraded', uptime: 98.7, url: `${BASE}/monitors/email` },
    { name: 'Webhooks worker', state: 'up', uptime: 99.9, url: `${BASE}/monitors/webhooks` },
    { name: 'Search index', state: 'up', uptime: 99.99, url: `${BASE}/monitors/search` },
    { name: 'docs.harbor.example', state: 'up', uptime: 100, url: `${BASE}/monitors/docs` },
    { name: 'Nightly backup', state: 'paused', uptime: 100, url: `${BASE}/monitors/backup` },
  ];
}

function ciRuns(limit = 12, repo = 'harbor') {
  const branches = [
    'main',
    'hbr-31-rate-limit-the-waitlist-endpoint',
    'jonas/notes-pagination',
    'lena/pricing-yearly-savings',
    'main',
    'tomasz/board-shortcuts',
  ];
  return Array.from({ length: limit }, (_, i) => {
    const state = i === 0 ? 'running' : i === 2 || i === 7 ? 'failed' : 'passed';
    return {
      title: repo === 'harbor-docs' ? `Build docs #${612 - i}` : `CI #${4120 - i}`,
      branch: repo === 'harbor-docs' ? 'main' : branches[i % branches.length],
      state,
      duration: Math.round((4 + rand(i + 11) * 6) * MIN),
      author: PEOPLE[(i + 2) % PEOPLE.length],
      time: iso(now() - i * 47 * MIN - rand(i) * 20 * MIN),
      url: `${BASE}/ci/${repo}/${4120 - i}`,
    };
  });
}

function incidents() {
  return [
    {
      title: 'Email provider delays',
      severity: 'minor',
      state: 'monitoring',
      time: iso(now() - 3 * HOUR),
      end: null,
      url: `${BASE}/incidents/88`,
    },
    {
      title: 'API errors after deploy dpl-1823',
      severity: 'major',
      state: 'resolved',
      time: iso(now() - 54 * HOUR),
      end: iso(now() - 51 * HOUR),
      url: `${BASE}/incidents/87`,
    },
    {
      title: 'Search index rebuild slow',
      severity: 'minor',
      state: 'resolved',
      time: iso(now() - 6 * DAY),
      end: iso(now() - 6 * DAY + 2 * HOUR),
      url: `${BASE}/incidents/86`,
    },
  ];
}

function timeline() {
  const d = deploys(12).map((r) => ({
    time: r.time,
    title: `Deploy: ${r.title}`,
    kind: 'deploy',
    url: r.url,
  }));
  const i = incidents().map((r) => ({
    time: r.time,
    end: r.end,
    title: r.title,
    kind: 'incident',
    url: r.url,
  }));
  return [...d, ...i].sort((a, b) => (a.time < b.time ? 1 : -1));
}

function revenue(months = 12) {
  const rows = [];
  for (let m = months - 1; m >= 0; m--) {
    const date = new Date(day0());
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() - m);
    const i = months - m;
    rows.push({
      month: date.toISOString(),
      mrr: Math.round(8200 * 1.11 ** i + rand(i) * 900),
      expansion: Math.round(400 + i * 120 + rand(i + 3) * 200),
    });
  }
  return rows;
}

const spark = (seed, n = 14, base = 100, spread = 30) =>
  Array.from({ length: n }, (_, i) => Math.round(base + i * (spread / n) + rand(seed + i) * spread));

/** One row for a stat widget: value, the previous window's value, a trend and a short note. */
function kpi(name) {
  const wobble = rand(Math.floor(now() / (5 * MIN))) * 0.04;
  const k = {
    signups_today: {
      value: Math.round(132 * (1 + wobble)),
      previous: 118,
      spark: spark(1),
      note: 'Since midnight UTC',
    },
    waitlist: {
      value: 4812 + (Math.floor(now() / HOUR) % 40),
      previous: 4310,
      spark: spark(2, 14, 3900, 900),
      note: '502 this week',
    },
    error_rate: {
      value: round(0.42 + wobble),
      previous: 0.61,
      spark: errorRate(2).map((r) => r.api),
      note: 'API, last 24 hours',
    },
    p95: {
      value: Math.round(312 * (1 + wobble)),
      previous: 288,
      spark: latency(2).map((r) => r.p95),
      note: 'GET /prospects/:id slowest',
    },
    deploys_week: {
      value: 23,
      previous: 19,
      spark: [2, 4, 3, 5, 1, 0, 4, 3, 5, 2, 4, 3, 0, 4],
      note: '2 failed, both rolled back',
    },
    mrr: { value: 31840, previous: 28650, spark: revenue().map((r) => r.mrr), note: '+11% month over month' },
    active_workspaces: {
      value: 1284,
      previous: 1190,
      spark: spark(4, 14, 1100, 180),
      note: 'Used in the last 7 days',
    },
    uptime: {
      value: 99.96,
      previous: 99.91,
      spark: [99.9, 99.95, 100, 99.99, 99.97, 99.96, 99.98],
      note: '30 days, all monitors',
    },
    page_views: { value: 18420, previous: 16100, spark: spark(5, 14, 900, 600), note: 'Docs, last 7 days' },
    broken_links: { value: 3, previous: 7, spark: [9, 8, 8, 7, 7, 5, 3], note: 'Found by the nightly crawl' },
    search_no_results: {
      value: 41,
      previous: 52,
      spark: spark(6, 14, 30, 30),
      note: 'Top: “webhooks”, “SSO”',
    },
  }[name];
  return k ? [k] : [];
}

function quota(name) {
  if (name === 'email')
    return [{ value: 38_400 + (Math.floor(now() / HOUR) % 300), max: 50_000, note: 'Resets on the 1st' }];
  if (name === 'ci_minutes') return [{ value: 2_140, max: 3_000, note: 'Included minutes this month' }];
  return [];
}

const TOOLS = {
  list_deploys: {
    description: 'Lists recent deploys of the web and API apps.',
    run: (a) => deploys(a.limit, a.app),
  },
  error_rate: {
    description: 'Error rate in percent for web and API, every 3 hours.',
    run: (a) => errorRate(a.days),
  },
  latency: {
    description: 'API latency p50 and p95 in milliseconds, every 3 hours.',
    run: (a) => latency(a.days),
  },
  signups: { description: 'Daily signups, waitlist joins and activations.', run: (a) => signups(a.days) },
  list_monitors: {
    description: 'Uptime monitors with their state and 30-day uptime.',
    run: () => monitors(),
  },
  ci_runs: { description: 'Latest CI runs of a repo.', run: (a) => ciRuns(a.limit, a.repo) },
  list_incidents: { description: 'Incidents of the last two weeks.', run: () => incidents() },
  events: { description: 'Deploys and incidents on one time line.', run: () => timeline() },
  revenue: { description: 'Monthly recurring revenue in USD, by month.', run: (a) => revenue(a.months) },
  kpi: { description: 'One number with its previous value and trend, by name.', run: (a) => kpi(a.name) },
  quota: { description: 'How much of a monthly allowance is used.', run: (a) => quota(a.name) },
};

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined) return; // a notification
  switch (msg.method) {
    case 'initialize':
      return send({
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'harbor-ops', version: '1.0.0' },
        },
      });
    case 'ping':
      return send({ id: msg.id, result: {} });
    case 'tools/list':
      return send({
        id: msg.id,
        result: {
          tools: Object.entries(TOOLS).map(([name, t]) => ({
            name,
            description: t.description,
            inputSchema: {
              type: 'object',
              properties: {
                limit: { type: 'number' },
                days: { type: 'number' },
                months: { type: 'number' },
                app: { type: 'string' },
                repo: { type: 'string' },
                name: { type: 'string' },
              },
            },
            annotations: { readOnlyHint: true, destructiveHint: false },
          })),
        },
      });
    case 'tools/call': {
      const tool = TOOLS[msg.params?.name];
      if (!tool) return send({ id: msg.id, error: { code: -32602, message: 'No such tool.' } });
      const rows = tool.run(msg.params.arguments ?? {});
      return send({ id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ rows }) }] } });
    }
    default:
      return send({ id: msg.id, error: { code: -32601, message: `No method ${msg.method}.` } });
  }
});
