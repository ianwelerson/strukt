// End to end without Orca: the bundled worker, the acme-ops mock MCP server and Strukt's
// read and transform code, under Strukt's safety rules.
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

/** The mock project the tests run against (plugins/orca/testing/acme-shop). */
const FIXTURE = new URL('../../testing/acme-shop', import.meta.url).pathname;

/** This file's own data folder, set right before its worker starts (test files share one process). */
const DATA = join(tmpdir(), `strukt-orca-test-${process.pid}`);
const ROOT = mkdtempSync(join(tmpdir(), 'acme-'));
cpSync(FIXTURE, ROOT, { recursive: true });
const text = readFileSync(join(ROOT, '.strukt/dashboards/ops.json'), 'utf8');

test('a dashboard runs only confirmed read-only calls and draws Strukt widgets from them', async () => {
  const host = mockHost({
    capabilities: ['workspace:read', 'workspace:write', 'storage:own', 'secrets:own'],
    results: {
      'project.list': {
        projects: [{ id: 'acme', name: 'acme-shop', kind: 'git', hostId: 'local', path: ROOT }],
        truncated: false,
      },
      'workspace.list': { workspaces: [], truncated: false },
    },
  });
  process.env.STRUKT_ORCA_DATA = DATA;
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), { host });
  const refused = await worker.request('dash.view', { text });
  assert.equal(refused.pending.length, 0, 'nothing connects before you allow the server');
  // The repo's server is new to this Mac: it runs only after you read its command and allow it.
  await worker.request('conn.check', { projectId: 'acme', id: 'acme-ops', allow: true });

  await worker.request('dash.refresh', { text });
  let view = await worker.request('dash.view', { text });
  assert.equal(view.ok, true);
  const review = view.pending
    .filter((p) => p.kind === 'review')
    .map((p) => p.tool)
    .sort();
  const unmarked = view.pending.filter((p) => p.kind === 'unmarked').map((p) => p.tool);
  assert.deepEqual(review, [
    'daily_metrics',
    'error_budget',
    'list_deploys',
    'list_incidents',
    'service_status',
  ]);
  assert.deepEqual(unmarked, ['support_queue']);
  assert.equal(view.results['deploys-count']?.rows.length, 0, 'nothing ran before you confirmed');

  await worker.request('dash.allow', {
    text,
    callIds: view.pending.filter((p) => p.kind === 'review').map((p) => p.callId),
  });
  view = await worker.request('dash.view', { text });
  assert.equal(view.results['deploys-count']?.rows[0]?.value, 18);
  assert.equal(view.results.services?.rows.length, 6);
  assert.ok((view.results.errors?.rows.length ?? 0) >= 14);
  assert.equal(view.results.support?.problem?.kind, 'unmarked', 'the unmarked tool still waits');

  await worker.request('dash.allow', { text, callIds: view.pending.map((p) => p.callId) });
  view = await worker.request('dash.view', { text });
  assert.equal(view.results.support?.rows.length, 3);
  assert.equal(view.pending.length, 0);

  const list = await worker.request('dash.list');
  // The sandbox may hold dashboards you made by hand: only these two are checked.
  const titles = list.dashboards.map((d) => d.title);
  for (const t of ['Production', 'Sales']) assert.ok(titles.includes(t), `${t} is listed`);
  await worker.deactivate();
});
