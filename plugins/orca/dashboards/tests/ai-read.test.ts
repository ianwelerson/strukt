// A source that reads its result with AI: the raw result goes to the model reader with the fields
// the spec names, and its rows feed the widget. A stand-in reader answers, so no tokens are spent.
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

const FIXTURE = new URL('../../testing/acme-shop', import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), 'sd-ai-read-'));
const DATA = join(tmp, 'data');
const ROOT = join(tmp, 'acme-shop');
cpSync(FIXTURE, ROOT, { recursive: true });

const SPEC = {
  version: 1,
  id: 'states',
  title: 'States',
  sources: {
    states: {
      server: 'acme-ops',
      tool: 'service_status',
      read: { from: 'model', fields: ['service', 'state'] },
    },
  },
  widgets: [
    {
      id: 'states-table',
      type: 'table',
      x: 0,
      y: 0,
      w: 6,
      h: 4,
      data: { source: 'states' },
      props: {
        label: 'States',
        columns: [
          { field: 'service', label: 'Service' },
          { field: 'state', label: 'State' },
        ],
      },
    },
  ],
};

test('a source read with AI gets its rows from the model reader, with the fields the spec names', async () => {
  const asked: { fields: readonly string[]; what: string; raw: string }[] = [];
  (globalThis as { __struktModelReader?: unknown }).__struktModelReader = {
    async read(r: {
      fields: readonly string[];
      what: string;
      result: { text: string; structured?: unknown };
    }) {
      asked.push({ fields: r.fields, what: r.what, raw: r.result.text });
      return { rows: [{ service: 'checkout', state: 'degraded' }], truncated: false };
    },
  };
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
  // The repo's server is new to this Mac: it runs only after you read its command and allow it.
  await worker.request('conn.check', { projectId: 'acme', id: 'acme-ops', allow: true });
  try {
    // The dashboard lives in the project's files, as Strukt keeps it.
    const text = JSON.stringify(SPEC, null, 2);
    writeFileSync(join(ROOT, '.strukt/dashboards/states.json'), text);
    await worker.request('dash.refresh', { text });
    let view = await worker.request('dash.view', { text });
    assert.equal(asked.length, 0, 'nothing is read before you confirm the call');
    await worker.request('dash.allow', { text, callIds: view.pending.map((p) => p.callId) });
    view = await worker.request('dash.view', { text });
    assert.deepEqual(view.results['states-table']?.rows, [{ service: 'checkout', state: 'degraded' }]);
    assert.deepEqual(asked[0]!.fields, ['service', 'state']);
    assert.equal(asked[0]!.what, 'service_status');
    assert.ok(asked[0]!.raw.length > 0, 'the model reads the raw result');
  } finally {
    delete (globalThis as { __struktModelReader?: unknown }).__struktModelReader;
    await worker.deactivate();
  }
});
