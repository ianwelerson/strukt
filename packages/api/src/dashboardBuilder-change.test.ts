/**
 * Change with AI in plain words, on a scripted fake agent: no tokens. Each of the
 * three example requests ends in one change card for the open dashboard and, once applied,
 * edits that same file. No second dashboard ever appears.
 */
import { createDashboards, projectSpecSource, type McpCaller } from '@strukt/core';
import { createHome } from '@strukt/home';
import { ProviderRegistry, type AgentEvent, type HostTool } from '@strukt/providers';
import { createFakeProvider, type FakeScript } from '@strukt/providers/testing';
import type { DashboardChangePreview } from '@strukt/shared';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

const EMAIL = {
  version: 1,
  id: 'email',
  title: 'Email',
  vars: { range: '7d' },
  controls: [{ kind: 'range', var: 'range', options: ['24h', '7d', '30d'] }],
  sources: {
    metrics: {
      server: 'resend',
      tool: 'get-email-metrics',
      args: { since: '{{now-var.range}}' },
      read: { from: 'structured', path: '$.data' },
    },
  },
  widgets: [
    {
      id: 'sent',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'metrics', reduce: { op: 'sum', field: 'sent' } },
      props: { label: 'Sent' },
    },
  ],
};

let heard: { tool: string; ok: boolean; text: string }[] = [];
async function* callTool(tools: readonly HostTool[], name: string, args: Record<string, unknown>) {
  const id = `tu-${heard.length}`;
  yield { type: 'tool_use', id, name: `mcp__strukt__${name}`, input: args } as AgentEvent;
  const t = tools.find((x) => x.name === name);
  const out = t ? await t.run(args) : { text: `no tool ${name}`, isError: true };
  heard.push({ tool: name, ok: !out.isError, text: out.text });
  yield { type: 'tool_result', toolUseId: id, ok: !out.isError, output: out.text } as AgentEvent;
}

const script: FakeScript = async function* ({ message, session }) {
  const tools = session.options.hostTools!.tools;
  const projectId = /\[([^\]]+)\], built from Home/.exec(session.options.instructions ?? '')![1]!;
  const said = message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, '');
  const change = (ops: Record<string, unknown>) =>
    callTool(tools, 'dashboardBuilder_change', { projectId, dashboardId: 'email', ...ops });
  yield* callTool(tools, 'dashboards_get', { projectId, dashboardId: 'email' });
  if (/last 24 hours/.test(said)) yield* change({ vars: { range: '24h' } });
  else if (/successful and failed deliveries/.test(said))
    yield* change({
      add: [
        {
          id: 'outcomes',
          type: 'bar',
          x: 3,
          y: 0,
          w: 9,
          h: 2,
          data: { source: 'metrics', sort: { field: 'date', dir: 'asc' } },
          props: {
            label: 'Delivered and failed per day',
            x: 'date',
            series: [
              { field: 'delivered', label: 'Delivered' },
              { field: 'failed', label: 'Failed' },
            ],
          },
        },
      ],
    });
  else if (/Linear task data with our deployment metrics/.test(said))
    yield* change({
      sources: {
        tasks: { server: 'linear', tool: 'list-issues', read: { from: 'structured', path: '$.issues' } },
        deploys: {
          server: 'hosting',
          tool: 'list-deployments',
          read: { from: 'structured', path: '$.deployments' },
        },
      },
      add: [
        {
          id: 'work-and-deploys',
          type: 'timeline',
          x: 0,
          y: 2,
          w: 12,
          h: 2,
          data: {
            merge: [
              { source: 'tasks', time: 'completedAt', title: 'title' },
              { source: 'deploys', time: 'createdAt', title: 'app' },
            ],
          },
          props: {
            label: 'Tasks done and deploys',
            kinds: [
              { value: 'tasks', label: 'Tasks' },
              { value: 'deploys', label: 'Deploys' },
            ],
          },
        },
      ],
    });
  yield { type: 'text', text: 'The card shows the change.' };
};

let d: TestDaemon;
let folder: string;
let projectId: string;

beforeEach(async () => {
  heard = [];
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-api-change-')));
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    createFakeProvider({ script }),
  );
  const known = ['resend', 'linear', 'hosting'];
  const mcp: McpCaller = {
    server: (_p, id) => (known.includes(id) ? { key: id, displayName: id, enabled: true } : null),
    listTools: async (_p, id) =>
      ({
        resend: [{ name: 'get-email-metrics', annotations: { readOnlyHint: true } }],
        linear: [{ name: 'list-issues', annotations: { readOnlyHint: true } }],
        hosting: [{ name: 'list-deployments', annotations: { readOnlyHint: true } }],
      })[id] ?? [],
    callTool: async (_p, _s, tool) => {
      if (tool === 'list-issues')
        return {
          text: '',
          structured: { issues: [{ title: 'Fix login', completedAt: '2026-11-06T10:00:00Z' }] },
        };
      if (tool === 'list-deployments')
        return { text: '', structured: { deployments: [{ app: 'web', createdAt: '2026-11-06T11:00:00Z' }] } };
      return {
        text: '',
        structured: { data: [{ date: '2026-11-06', sent: 10, delivered: 9, failed: 1 }] },
      };
    },
  };
  d = await startTestDaemon({ ai: { registry, runtime: { idleCloseMs: 0 } } }, (core, call) => ({
    home: createHome({
      database: core.database,
      core,
      procedures: () => listProcedures(),
      call,
      cwd: folder,
    }),
    dashboards: createDashboards({
      database: core.database,
      specs: projectSpecSource({ files: core.dashboardFiles, projectIds: () => [projectId] }),
      mcp,
    }),
  }));
  d.core.settings.set({ key: 'ai.provider', value: 'fake' });
  projectId = d.core.projects.create({ repoPath: folder, name: 'web' }).id;
  d.core.dashboardFiles.save(projectId, EMAIL);
});
afterEach(async () => {
  await d.close();
  rmSync(folder, { recursive: true, force: true });
});

async function say(text: string) {
  const { api } = d.client();
  await api.projectChat.send.mutate({ projectId, text });
  let t = await api.projectChat.timeline.query({ projectId });
  for (
    let i = 0;
    i < 400 && (t.running || !t.messages.some((m) => m.kind === 'assistant' && m.seq > 0));
    i++
  ) {
    await new Promise((r) => setTimeout(r, 10));
    t = await api.projectChat.timeline.query({ projectId });
  }
  for (let i = 0; i < 300 && t.running; i++) {
    await new Promise((r) => setTimeout(r, 10));
    t = await api.projectChat.timeline.query({ projectId });
  }
  return t;
}

const files = () => readdirSync(join(folder, '.strukt', 'dashboards'));

async function changeCard(text: string) {
  const t = await say(text);
  const cards = t.actions.filter((a) => a.path?.startsWith('dashboardBuilder.'));
  // One card, a change to the open dashboard, never a new one.
  expect(cards.map((c) => c.path)).toEqual(['dashboardBuilder.change']);
  const card = cards[0]!;
  const p = (card.found as unknown as { preview: DashboardChangePreview }).preview;
  expect(p.dashboardId).toBe('email');
  expect(heard.at(-1)).toMatchObject({ tool: 'dashboardBuilder_change', ok: true });
  // Nothing changes until Apply.
  expect(d.core.dashboardFiles.get(projectId, 'email')!.widgets.map((w) => w.id)).toEqual(['sent']);
  const { api } = d.client();
  await api.projectChat.confirm.mutate({ projectId, actionId: card.id });
  expect(files()).toEqual(['email.json']);
  return { p, after: d.core.dashboardFiles.get(projectId, 'email')! };
}

describe('Change with AI edits the open dashboard in place', () => {
  it('“Show me emails sent during the last 24 hours” changes the range only', async () => {
    const { p, after } = await changeCard('Show me emails sent during the last 24 hours.');
    expect(p.diff.vars).toEqual([{ name: 'range', before: '7d', after: '24h' }]);
    expect([p.diff.added, p.diff.removed, p.diff.changed]).toEqual([[], [], []]);
    expect(p.diff.sources).toEqual({ added: [], removed: [], changed: [] });
    expect(after.vars).toEqual({ range: '24h' });
    expect(after.sources.metrics!.args).toEqual({ since: '{{now-var.range}}' });
    expect(after.widgets.map((w) => w.id)).toEqual(['sent']);
  });

  it('“Add a chart comparing successful and failed deliveries” adds one widget to it', async () => {
    const { p, after } = await changeCard('Add a chart comparing successful and failed deliveries.');
    expect(p.diff.added.map((w) => [w.id, w.type])).toEqual([['outcomes', 'bar']]);
    expect([p.diff.removed, p.diff.changed, p.diff.vars]).toEqual([[], [], []]);
    expect(p.results.outcomes!.rows).toEqual([{ date: '2026-11-06', sent: 10, delivered: 9, failed: 1 }]);
    expect(after.widgets.map((w) => w.id)).toEqual(['sent', 'outcomes']);
  });

  it('“Combine the Linear task data with our deployment metrics” merges two sources in it', async () => {
    const { p, after } = await changeCard('Combine the Linear task data with our deployment metrics.');
    expect(p.diff.sources.added.sort()).toEqual(['deploys', 'tasks']);
    expect(p.diff.added.map((w) => w.id)).toEqual(['work-and-deploys']);
    expect(p.results['work-and-deploys']!.rows.map((r) => r._source)).toEqual(['tasks', 'deploys']);
    expect(Object.keys(after.sources).sort()).toEqual(['deploys', 'metrics', 'tasks']);
  });
});
