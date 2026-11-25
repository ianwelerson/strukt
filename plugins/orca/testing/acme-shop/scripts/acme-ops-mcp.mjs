// A mock MCP server for the acme-shop demo: deploys, incidents, metrics and service status,
// generated from the date so every refresh looks alive. Stdio JSON-RPC, no dependencies.
// Tools are annotated like real ones: most are read-only, one is unmarked and one is destructive,
// so the dashboard safety rules (read-only only, ask for unmarked, never destructive) show.
import { createInterface } from 'node:readline';

const DAY = 86_400_000;
const now = () => Date.now();
const seeded = (n) => {
  const x = Math.sin(n * 9301 + 49297) * 233280;
  return x - Math.floor(x);
};
const dayIndex = (t) => Math.floor(t / DAY);
const SERVICES = ['checkout', 'catalog', 'search', 'payments', 'auth', 'emails'];
const AUTHORS = ['maya', 'tomás', 'lin', 'priya', 'ben'];

function deploys() {
  const out = [];
  const t0 = now();
  for (let i = 0; i < 18; i++) {
    const at = t0 - i * 3.3 * 3_600_000 - seeded(i) * 3_600_000;
    const r = seeded(dayIndex(at) * 31 + i);
    const state = i === 0 ? 'BUILDING' : r < 0.12 ? 'ERROR' : r < 0.16 ? 'CANCELED' : 'READY';
    out.push({
      id: `dpl_${(1000 + dayIndex(at) * 7 + i).toString(36)}`,
      service: SERVICES[Math.floor(seeded(i + 3) * SERVICES.length)],
      branch:
        i % 4 === 0
          ? 'main'
          : `feat/${['cart-badges', 'faster-search', 'refund-flow', 'promo-codes', 'dark-mode'][i % 5]}`,
      author: AUTHORS[i % AUTHORS.length],
      state,
      createdAt: new Date(at).toISOString(),
      durationMs: Math.round(60_000 + seeded(i + 7) * 240_000),
      url: `https://deploys.example.com/acme-shop/${i}`,
    });
  }
  return out;
}

function metrics(days = 14) {
  const out = [];
  const today = dayIndex(now());
  for (let d = days - 1; d >= 0; d--) {
    const i = today - d;
    const weekday = new Date(i * DAY).getUTCDay();
    const base = weekday === 0 || weekday === 6 ? 820 : 1140;
    out.push({
      day: new Date(i * DAY).toISOString().slice(0, 10),
      orders: Math.round(base + seeded(i) * 260 + (days - d) * 6),
      revenue: Math.round((base + seeded(i) * 260) * (38 + seeded(i + 1) * 9)),
      errors: Math.round(4 + seeded(i + 2) * 22 + (d === 3 ? 40 : 0)),
      p95: Math.round(180 + seeded(i + 4) * 90 + (d === 3 ? 160 : 0)),
      conversion: +(2.4 + seeded(i + 5) * 0.9).toFixed(2),
    });
  }
  return out;
}

function incidents() {
  const t = now();
  return [
    {
      id: 'inc-212',
      title: 'Payments timeouts in EU',
      severity: 'major',
      startedAt: new Date(t - 3 * DAY - 2 * 3_600_000).toISOString(),
      endedAt: new Date(t - 3 * DAY).toISOString(),
      state: 'resolved',
    },
    {
      id: 'inc-215',
      title: 'Search index lag',
      severity: 'minor',
      startedAt: new Date(t - 26 * 3_600_000).toISOString(),
      endedAt: new Date(t - 24 * 3_600_000).toISOString(),
      state: 'resolved',
    },
    {
      id: 'inc-218',
      title: 'Emails delayed',
      severity: 'minor',
      startedAt: new Date(t - 40 * 60_000).toISOString(),
      endedAt: null,
      state: 'investigating',
    },
  ];
}

function services() {
  const t = dayIndex(now());
  return SERVICES.map((name, i) => ({
    name,
    state: name === 'emails' ? 'degraded' : seeded(t + i) < 0.08 ? 'down' : 'operational',
    uptime: +(99.5 + seeded(t * 3 + i) * 0.49).toFixed(2),
    url: `https://status.example.com/${name}`,
  }));
}

function budget() {
  const used = Math.round(41 + seeded(dayIndex(now())) * 30);
  return { used, limit: 100, note: 'Error budget for this month. Resets on the 1st.' };
}

const TOOLS = [
  {
    name: 'list_deploys',
    description: 'Recent deploys of every service, newest first.',
    annotations: { readOnlyHint: true },
    run: () => deploys(),
  },
  {
    name: 'daily_metrics',
    description: 'Orders, revenue, errors, p95 latency and conversion per day.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { days: { type: 'number' } } },
    run: (a) => metrics(Math.min(60, Math.max(1, Number(a.days) || 14))),
  },
  {
    name: 'list_incidents',
    description: 'Incidents in the last week.',
    annotations: { readOnlyHint: true },
    run: () => incidents(),
  },
  {
    name: 'service_status',
    description: 'Each service and its state.',
    annotations: { readOnlyHint: true },
    run: () => services(),
  },
  {
    name: 'error_budget',
    description: 'How much of this month’s error budget is used.',
    annotations: { readOnlyHint: true },
    run: () => [budget()],
  },
  {
    name: 'support_queue',
    description: 'Open support tickets by priority. (Not annotated: a dashboard must ask before calling it.)',
    run: () => [
      { priority: 'urgent', open: 3 },
      { priority: 'high', open: 11 },
      { priority: 'normal', open: 42 },
    ],
  },
  {
    name: 'rollback_deploy',
    description: 'Roll a service back to its previous deploy.',
    annotations: { destructiveHint: true },
    run: () => {
      throw new Error('refused in the demo');
    },
  },
];

const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
createInterface({ input: process.stdin }).on('line', (line) => {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = req;
  if (method === 'initialize')
    send({
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'acme-ops', version: '1.0.0' },
      },
    });
  else if (method === 'tools/list')
    send({
      id,
      result: {
        tools: TOOLS.map(({ run: _run, ...t }) => ({
          inputSchema: { type: 'object', properties: {} },
          ...t,
        })),
      },
    });
  else if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === params?.name);
    if (!tool) return send({ id, error: { code: -32602, message: `No tool ${params?.name}` } });
    try {
      const rows = tool.run(params.arguments ?? {});
      send({
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(rows) }], structuredContent: { rows } },
      });
    } catch (e) {
      send({ id, result: { isError: true, content: [{ type: 'text', text: e.message }] } });
    }
  } else if (id !== undefined) send({ id, error: { code: -32601, message: `Unknown method ${method}` } });
});
