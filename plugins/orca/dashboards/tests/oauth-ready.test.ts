// A project whose only connection signs in with OAuth: until you sign in, Connections says so and
// Build with AI asks you to sign in, never for a secret it doesn't have. No network, no tokens.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

const tmp = mkdtempSync(join(tmpdir(), 'strukt-orca-oauth-'));
const DATA = join(tmp, 'data');
const ROOT = join(tmp, 'shop');
mkdirSync(join(ROOT, '.strukt'), { recursive: true });
writeFileSync(
  join(ROOT, '.strukt/mcp.json'),
  JSON.stringify({
    version: 1,
    servers: {
      tracker: { title: 'Tracker', url: 'https://mcp.tracker.example/mcp', transport: 'http', auth: 'oauth' },
    },
  }),
);

test('an OAuth connection you have not signed in to asks for a sign-in, not a secret', async () => {
  const host = mockHost({
    capabilities: [
      'workspace:read',
      'workspace:write',
      'storage:own',
      'secrets:own',
      'agent:launch',
      'agent:read',
    ],
    results: {
      'project.list': {
        projects: [{ id: 'shop', name: 'shop', kind: 'git', hostId: 'local', path: ROOT }],
        truncated: false,
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-shop',
            kind: 'folder',
            name: 'shop',
            projectId: 'shop',
            path: ROOT,
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
    },
  });
  process.env.STRUKT_ORCA_DATA = DATA;
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), { host });
  // Allowed, as when you add it in Connections yourself.
  await worker.request('conn.check', { projectId: 'shop', id: 'tracker', allow: true });
  try {
    const { connections } = await worker.request('conn.list', { projectId: 'shop' });
    assert.equal(connections.length, 1);
    assert.equal(connections[0]?.status, 'needs_sign_in');
    assert.deepEqual(connections[0]?.secrets, [], 'an OAuth server has no secret to type in');

    await assert.rejects(
      worker.request('ai.start', {
        projectId: 'shop',
        goal: 'Open issues',
        agent: 'claude',
        dashboardId: null,
      }),
      (e: unknown) =>
        e instanceof Error && /Sign in to shop's connections/.test(e.message) && !/secret/.test(e.message),
    );
  } finally {
    await worker.deactivate();
  }
});
