// A Build with AI session survives the worker stopping: the plan waits on its card again, Build it
// saves the stored plan, and the agent hears about it in its terminal. No tokens are spent.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

/** The mock project the tests run against (plugins/orca/testing/acme-shop). */
const FIXTURE = new URL('../../testing/acme-shop', import.meta.url).pathname;

const tmp = mkdtempSync(join(tmpdir(), 'sd-ai-restart-'));
/** This file's own data folder, set right before its worker starts (test files share one process). */
const DATA = join(tmp, 'data');
const ROOT = join(tmp, 'acme-shop');
cpSync(FIXTURE, ROOT, { recursive: true, filter: (p) => !p.includes('/.git/') && !p.endsWith('/.git') });
rmSync(join(ROOT, '.strukt', 'dashboards'), { recursive: true, force: true });

function ask(socket: string, session: string, req: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const c = createConnection(socket);
    let buf = '';
    c.on('connect', () => c.write(`${JSON.stringify({ ...req, sessionId: session })}\n`));
    c.on('data', (d) => (buf += d));
    c.on('end', () => {
      const m = JSON.parse(buf) as { ok: boolean; result?: unknown; error?: string };
      if (m.ok) resolve(m.result);
      else reject(new Error(m.error));
    });
    c.on('error', reject);
  });
}

const SPEC = {
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  sources: {
    deploys: {
      server: 'acme-ops',
      tool: 'list_deploys',
      read: { from: 'structured', path: '$.rows' },
      link: 'url',
    },
  },
  widgets: [
    {
      id: 'deploys-count',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 2,
      data: { source: 'deploys', reduce: { op: 'count', as: 'value' } },
      props: { label: 'Recent deploys' },
    },
  ],
};

test('a plan waiting on its card survives a restart, and Build it saves it', async () => {
  const host = mockHost({
    capabilities: [
      'workspace:read',
      'workspace:write',
      'storage:own',
      'secrets:own',
      'agent:launch',
      'agent:read',
      'terminal:send',
    ],
    results: {
      'project.list': {
        projects: [{ id: 'acme', name: 'acme-shop', kind: 'git', hostId: 'local', path: ROOT }],
        truncated: false,
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-acme',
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
      'agent.launch': { terminalId: 't-1' },
      'terminal.sendText': { accepted: true },
      'terminal.close': { closed: true },
    },
  });
  process.env.STRUKT_ORCA_DATA = DATA;
  const mod = await import('../dist/worker.mjs' as string);
  const first = await mountWorker(mod, { host, hooks: ['agent.launch.before'] });
  await first.request('conn.check', { projectId: 'acme', id: 'acme-ops', allow: true });
  const { sessionId } = await first.request('ai.start', {
    projectId: 'acme',
    goal: 'Recent deploys',
    agent: 'claude',
    dashboardId: null,
  });
  const d = await first.hooks.fire('agent.launch.before', {
    agent: 'claude',
    workspaceId: 'ws-acme',
    workspaceKind: 'folder',
    command: 'claude',
    env: {},
  });
  const command = d.kind === 'continue' ? d.event.command : '';
  const file = command.match(/--mcp-config '([^']+)'/)?.[1] ?? '';
  const sock = (
    JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Record<string, { env: Record<string, string> }> }
  ).mcpServers['strukt-dashboards']!.env.STRUKT_DASH_SOCKET!;

  // The agent shows a plan and waits; the worker stops.
  const waiting = ask(sock, sessionId, { op: 'call', name: 'dashboardBuilder_build', args: { spec: SPEC } });
  for (let i = 0; i < 50 && (await first.request('ai.get', { sessionId })).session?.status !== 'plan'; i++)
    await new Promise((r) => setTimeout(r, 100));
  await first.deactivate();
  const told = (await waiting) as { waiting: boolean; next: string };
  assert.equal(told.waiting, true, 'the agent is told to wait, not that the user said no');

  // A new worker reopens the card, and Build it saves the plan it kept.
  const second = await mountWorker(mod, { host, hooks: ['agent.launch.before'] });
  try {
    const again = (await second.request('ai.get', { sessionId })).session;
    assert.equal(again?.status, 'plan');
    assert.equal(again?.plan?.preview.results['deploys-count']?.rows[0]?.value, 18);
    await second.request('ai.decide', { sessionId, decision: 'build' });
    const saved = JSON.parse(readFileSync(join(ROOT, '.strukt/dashboards/deploys.json'), 'utf8')) as {
      title: string;
    };
    assert.equal(saved.title, 'Deploys');
    assert.equal((await second.request('ai.get', { sessionId })).session?.status, 'built');
    const sent = host.callsOf('terminal.sendText') as { terminalId: string; text: string }[];
    assert.ok(
      sent.some((c) => c.terminalId === 't-1' && /built the dashboard/.test(c.text)),
      'the agent hears it was built',
    );
    assert.equal(existsSync(join(DATA, 'dashboards', 'sessions.json')), true);
  } finally {
    await second.deactivate();
  }
});
