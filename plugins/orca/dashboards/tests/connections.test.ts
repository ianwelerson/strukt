// Connections and the builder without Orca: an API source with a bearer token kept in secrets
// (never in the file), a source tested for the builder, and a new dashboard made from scratch.
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

/** The mock project the tests run against (plugins/orca/testing/acme-shop). */
const FIXTURE = new URL('../../testing/acme-shop', import.meta.url).pathname;

/** This file's own data folder, set right before its worker starts (test files share one process). */
const DATA = join(tmpdir(), `strukt-orca-conn-${process.pid}`);
const ROOT = mkdtempSync(join(tmpdir(), 'acme-'));
cpSync(join(FIXTURE, '.strukt'), join(ROOT, '.strukt'), { recursive: true });
cpSync(join(FIXTURE, 'scripts'), join(ROOT, 'scripts'), { recursive: true });

const seen: { url: string; auth?: string }[] = [];
(globalThis as Record<string, unknown>).__struktApiDeps = {
  resolve: async () => [{ address: '93.184.216.34', family: 4 }],
  send: async (req: { url: URL; headers: Record<string, string> }) => {
    seen.push({ url: req.url.toString(), auth: req.headers.authorization ?? req.headers.Authorization });
    const body = JSON.stringify({
      items: [
        { plan: 'pro', seats: 12 },
        { plan: 'team', seats: 30 },
      ],
    });
    return { status: 200, headers: { 'content-type': 'application/json' }, body: [body] };
  },
};

test('an API source keeps its token out of the file and feeds the builder', async () => {
  const host = mockHost({
    capabilities: ['workspace:read', 'workspace:write', 'storage:own', 'secrets:own'],
    results: {
      'project.list': {
        projects: [{ id: 'acme', name: 'acme-shop', kind: 'git', hostId: 'local', path: ROOT }],
        truncated: false,
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws1',
            kind: 'folder',
            name: 'acme-shop',
            projectId: 'acme',
            path: ROOT,
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'workspace.open': { opened: true },
      'editor.open': { opened: true },
    },
  });
  process.env.STRUKT_ORCA_DATA = DATA;
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), { host });
  await worker.request('conn.check', { projectId: 'acme', id: 'acme-ops', allow: true });

  const saved = await worker.request('conn.save', {
    projectId: 'acme',
    id: '',
    input: {
      kind: 'api',
      title: 'Billing',
      url: 'https://billing.example.com/v1/plans',
      method: 'GET',
      auth: { type: 'bearer' },
      authValue: 'Bearer sk-test-123',
      query: [{ name: 'limit', value: '50' }],
      items: '',
    },
  });
  assert.equal(saved.id, 'billing');
  // The open panels hear about it, so a New dashboard form waiting for a connection shows it.
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(
    worker.posts.some((p) => p.event === 'dash.changed'),
    'a saved connection tells the panels',
  );
  const file = readFileSync(join(ROOT, '.strukt/mcp.json'), 'utf8');
  assert.ok(!file.includes('sk-test-123'), 'the token never lands in the repo file');
  assert.ok(file.includes('billing.example.com'));

  const { connections } = await worker.request('conn.list', { projectId: 'acme' });
  const billing = connections.find((c) => c.id === 'billing')!;
  assert.equal(billing.kind, 'api');
  assert.deepEqual(billing.secrets, [{ name: 'Authorization', set: true }]);
  assert.ok(connections.some((c) => c.id === 'acme-ops' && c.kind === 'command'));

  const check = await worker.request('conn.check', { projectId: 'acme', id: 'billing' });
  assert.equal(check.ok, true, check.message);
  assert.deepEqual(check.tools, ['fetch']);

  const tested = await worker.request('dash.test', {
    projectId: 'acme',
    source: {
      server: 'billing',
      tool: 'fetch',
      args: {},
      read: { from: 'structured', path: '$.items' },
    } as never,
  });
  assert.equal(tested.error, null, String(tested.error));
  assert.equal(tested.rows.length, 2);
  assert.equal(seen.at(-1)?.auth, 'Bearer sk-test-123', 'the prefix goes back on once, when it sends');
  assert.ok(seen.at(-1)?.url.includes('limit=50'));

  const tools = await worker.request('dash.tools', { projectId: 'acme', serverId: 'acme-ops' });
  assert.equal(tools.error, null, String(tools.error));
  assert.ok(tools.tools.length >= 6);
  const refused = await worker.request('dash.test', {
    projectId: 'acme',
    source: { server: 'acme-ops', tool: 'support_queue', args: {}, read: { from: 'structured' } } as never,
  });
  assert.ok(refused.error?.includes('read-only'), 'an unmarked tool is not run to test it');

  const made = await worker.request('dash.create', { projectId: 'acme', title: 'Billing overview' });
  assert.equal(made.file, '.strukt/dashboards/billing-overview.json');
  assert.ok(existsSync(join(ROOT, made.file)));
  const list = await worker.request('dash.list');
  assert.ok(list.dashboards.some((d) => d.title === 'Billing overview' && d.valid));

  // The Strukt app reads the same file: Strukt's name, written through the worker, checked first.
  const read = await worker.request('dash.read', { projectId: 'acme', file: made.file });
  const spec = JSON.parse(read.text) as { title: string };
  spec.title = 'Billing at a glance';
  await worker.request('dash.write', {
    projectId: 'acme',
    file: made.file,
    text: JSON.stringify(spec, null, 2),
  });
  assert.match(readFileSync(join(ROOT, made.file), 'utf8'), /Billing at a glance/);
  await assert.rejects(
    worker.request('dash.write', { projectId: 'acme', file: made.file, text: '{"nope": true}' }),
    /./,
  );

  // An older *.dashboard.json is renamed to Strukt's <id>.json.
  writeFileSync(
    join(ROOT, '.strukt/dashboards/legacy.dashboard.json'),
    JSON.stringify({ version: 1, id: 'legacy', title: 'Legacy', sources: {}, widgets: [] }),
  );
  const listed = (await worker.request('dash.list')).dashboards.find((d) =>
    d.file.endsWith('legacy.dashboard.json'),
  );
  assert.equal(listed?.legacy, true);
  const moved = await worker.request('dash.migrate', {
    projectId: 'acme',
    file: '.strukt/dashboards/legacy.dashboard.json',
  });
  assert.equal(moved.file, '.strukt/dashboards/legacy.json');
  assert.ok(existsSync(join(ROOT, moved.file)));

  await worker.request('conn.remove', { projectId: 'acme', id: 'billing' });
  assert.ok(!readFileSync(join(ROOT, '.strukt/mcp.json'), 'utf8').includes('billing.example.com'));
  // A server that signs in with OAuth: the file says so, no token is asked for, and it waits for Sign in.
  const signs = await worker.request('conn.save', {
    projectId: 'acme',
    id: '',
    input: {
      kind: 'url',
      title: 'Ops cloud',
      url: 'https://mcp.example.com/mcp',
      transport: 'http',
      headers: [],
      oauth: true,
    },
  });
  const entry = (
    JSON.parse(readFileSync(join(ROOT, '.strukt/mcp.json'), 'utf8')) as {
      servers: Record<string, { auth?: string }>;
    }
  ).servers[signs.id]!;
  assert.equal(entry.auth, 'oauth');
  const oauthRow = (await worker.request('conn.list', { projectId: 'acme' })).connections.find(
    (c) => c.id === signs.id,
  )!;
  assert.deepEqual([oauthRow.status, oauthRow.oauth, oauthRow.secrets.length], ['needs_sign_in', true, 0]);
  const signCheck = await worker.request('conn.check', { projectId: 'acme', id: signs.id });
  assert.equal(signCheck.ok, false);
  assert.match(signCheck.message, /Sign in to Ops cloud first/);

  await worker.deactivate();
});
