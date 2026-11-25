import { createDashboards, projectSpecSource, type McpCaller } from '@strukt/core';
import { dashboardApprovals } from '@strukt/db';
import { createHome } from '@strukt/home';
import { ProviderRegistry, type AgentEvent, type HostTool } from '@strukt/providers';
import { createFakeProvider, type FakeScript } from '@strukt/providers/testing';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

const SOURCE = {
  server: 'hosting',
  tool: 'list_deployments',
  args: { limit: 20 },
  read: { from: 'structured', path: '$.deployments' },
  link: 'url',
};
const STAT = {
  id: 'failed',
  type: 'stat',
  x: 0,
  y: 0,
  w: 3,
  h: 1,
  data: { source: 'deploys', filter: { state: 'ERROR' }, reduce: 'count' },
  props: { label: 'Failed deploys', value: 'value' },
};
const LIST = {
  id: 'recent',
  type: 'list',
  x: 3,
  y: 0,
  w: 9,
  h: 3,
  data: { source: 'deploys', limit: 10 },
  props: { label: 'Recent deploys', title: 'id', meta: 'app' },
};
const SPEC = {
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  sources: { deploys: SOURCE },
  widgets: [STAT, LIST],
};

/** What the scripted agent heard back from its tools, in order. */
let heard: { tool: string; ok: boolean; text: string }[] = [];

async function* callTool(tools: readonly HostTool[], name: string, args: Record<string, unknown>) {
  const id = `tu-${heard.length}`;
  yield { type: 'tool_use', id, name: `mcp__strukt__${name}`, input: args } as AgentEvent;
  const t = tools.find((x) => x.name === name);
  const out = t ? await t.run(args) : { text: `no tool ${name}`, isError: true };
  heard.push({ tool: name, ok: !out.isError, text: out.text });
  yield { type: 'tool_result', toolUseId: id, ok: !out.isError, output: out.text } as AgentEvent;
}

/** The project chat on the fake agent, building and changing a dashboard through its tools. */
const script: FakeScript = async function* ({ message, session }) {
  const tools = session.options.hostTools!.tools;
  const projectId = /\[([^\]]+)\], built from Home/.exec(session.options.instructions ?? '')![1]!;
  const said = message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, '');
  if (/dashboard of deploys/.test(said)) {
    yield* callTool(tools, 'dashboardBuilder_catalog', {});
    yield* callTool(tools, 'dashboardBuilder_sample', { projectId, source: SOURCE });
    // A first try that isn't valid, then the fixed one.
    yield* callTool(tools, 'dashboardBuilder_build', {
      projectId,
      spec: { ...SPEC, widgets: [{ ...STAT, type: 'pie' }, LIST] },
    });
    yield* callTool(tools, 'dashboardBuilder_build', { projectId, spec: SPEC });
    yield { type: 'text', text: 'The card shows the plan.' };
    return;
  }
  if (/sample redeploy/.test(said)) {
    yield* callTool(tools, 'dashboardBuilder_sample', { projectId, source: { ...SOURCE, tool: 'redeploy' } });
    yield { type: 'text', text: 'It is not read-only.' };
    return;
  }
  if (/add uptime/.test(said)) {
    yield* callTool(tools, 'dashboards_get', { projectId, dashboardId: 'deploys' });
    yield* callTool(tools, 'dashboardBuilder_change', {
      projectId,
      dashboardId: 'deploys',
      remove: ['failed'],
      change: [{ ...LIST, props: { label: 'Latest deploys', title: 'id', meta: 'state' } }],
      add: [
        {
          id: 'uptime',
          type: 'stat',
          x: 0,
          y: 0,
          w: 3,
          h: 1,
          data: { source: 'uptime' },
          props: { label: 'Uptime', value: 'uptime', format: 'percent' },
        },
      ],
      sources: { uptime: { server: 'hosting', tool: 'get_uptime', read: { from: 'structured' } } },
    });
    yield { type: 'text', text: 'The card shows the change.' };
    return;
  }
  yield { type: 'text', text: 'What would you like to see?' };
};

let d: TestDaemon;
let folder: string;
let projectId: string;
let called: string[];

beforeEach(async () => {
  heard = [];
  called = [];
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-api-builder-')));
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    createFakeProvider({ script }),
  );
  const mcp: McpCaller = {
    server: (_p, id) => (id === 'hosting' ? { key: id, displayName: 'Hosting', enabled: true } : null),
    listTools: async () => [
      { name: 'list_deployments', annotations: { readOnlyHint: true } },
      { name: 'get_uptime', annotations: { readOnlyHint: true } },
      { name: 'redeploy', annotations: { readOnlyHint: false, destructiveHint: true } },
    ],
    callTool: async (_p, _s, tool) => {
      called.push(tool);
      if (tool === 'get_uptime') return { text: '', structured: { uptime: 99.9 } };
      return {
        text: '',
        structured: {
          deployments: [
            { id: 'd1', state: 'READY', app: 'web', url: 'https://example.com/d/d1' },
            { id: 'd2', state: 'ERROR', app: 'api', url: 'https://example.com/d/d2' },
          ],
        },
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
    i < 300 && (t.running || !t.messages.some((m) => m.kind === 'assistant' && m.seq > 0));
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

const approvals = () => d.core.database.db.select().from(dashboardApprovals).all();

describe('building dashboards in the project chat', () => {
  it('samples, bounces the invalid proposal, shows a plan card and builds only on confirm', async () => {
    const t = await say('a dashboard of deploys please');
    expect(heard.map((h) => [h.tool, h.ok])).toEqual([
      ['dashboardBuilder_catalog', true],
      ['dashboardBuilder_sample', true],
      ['dashboardBuilder_build', false],
      ['dashboardBuilder_build', true],
    ]);
    // The invalid one went back to the agent with the problem; no card for it.
    expect(heard[2]!.text).toMatch(/widgets\.0\.type/);
    expect(heard[2]!.text).toMatch(/nothing was shown to the user/);
    expect(t.actions).toHaveLength(1);
    const card = t.actions[0]!;
    expect(card).toMatchObject({ kind: 'call', path: 'dashboardBuilder.build', status: 'pending' });
    const preview = (card.found as { preview: Record<string, unknown> }).preview as {
      calls: { id: string; tool: string }[];
      results: Record<string, { rows: unknown[] }>;
    };
    expect(preview.calls.map((c) => [c.id, c.tool])).toEqual([['deploys', 'list_deployments']]);
    expect(preview.results.recent!.rows).toHaveLength(2);
    // Sampled read-only calls only; nothing saved or approved yet.
    expect(called.every((c) => c === 'list_deployments')).toBe(true);
    expect(d.core.dashboardFiles.list(projectId)).toEqual([]);
    expect(approvals()).toEqual([]);

    const { api } = d.client();
    const done = await api.projectChat.confirm.mutate({ projectId, actionId: card.id });
    expect(done.status).toBe('done');
    expect(done.result).toMatchObject({ dashboardId: 'deploys', approved: ['deploys'], refused: [] });
    expect(d.core.dashboardFiles.get(projectId, 'deploys')?.widgets.map((w) => w.id)).toEqual([
      'failed',
      'recent',
    ]);
    // Exactly the calls the card listed are approved.
    expect(approvals().map((a) => a.sourceId)).toEqual(preview.calls.map((c) => c.id));
  });

  it('saves nothing when you decline the plan', async () => {
    const t = await say('a dashboard of deploys please');
    const { api } = d.client();
    await api.projectChat.decline.mutate({ projectId, actionId: t.actions[0]!.id });
    expect(d.core.dashboardFiles.list(projectId)).toEqual([]);
    expect(approvals()).toEqual([]);
    // The conversation goes on: the next message tells the agent.
    const next = await say('something else then');
    expect(next.messages.at(-1)?.text).toBe('What would you like to see?');
  });

  it('refuses to sample a tool that is not read-only', async () => {
    await say('sample redeploy');
    expect(heard[0]).toMatchObject({ tool: 'dashboardBuilder_sample', ok: true });
    expect(JSON.parse(heard[0]!.text)).toMatchObject({ refused: true, rows: [] });
    expect(called).toEqual([]);
  });

  it('proposes a change as a widget diff and applies it on confirm', async () => {
    d.core.dashboardFiles.save(projectId, SPEC);
    const t = await say('add uptime and drop failed');
    const card = t.actions.find((a) => a.path === 'dashboardBuilder.change')!;
    const p = (card.found as { preview: Record<string, unknown> }).preview as {
      diff: {
        added: { id: string }[];
        removed: { id: string }[];
        changed: { before: { props: { label: string } }; after: { props: { label: string } } }[];
      };
    };
    expect(p.diff.added.map((w) => w.id)).toEqual(['uptime']);
    expect(p.diff.removed.map((w) => w.id)).toEqual(['failed']);
    expect(p.diff.changed.map((c) => [c.before.props.label, c.after.props.label])).toEqual([
      ['Recent deploys', 'Latest deploys'],
    ]);
    expect(d.core.dashboardFiles.get(projectId, 'deploys')?.widgets.map((w) => w.id)).toEqual([
      'failed',
      'recent',
    ]);
    const { api } = d.client();
    await api.projectChat.confirm.mutate({ projectId, actionId: card.id });
    expect(d.core.dashboardFiles.get(projectId, 'deploys')?.widgets.map((w) => w.id)).toEqual([
      'recent',
      'uptime',
    ]);
    expect(
      approvals()
        .map((a) => a.sourceId)
        .sort(),
    ).toEqual(['deploys', 'uptime']);
  });

  it('starts a dashboard conversation from Build with AI', async () => {
    const { api } = d.client();
    await api.projectChat.dashboard.mutate({ projectId, server: 'hosting' });
    let t = await api.projectChat.timeline.query({ projectId });
    for (let i = 0; i < 300 && (t.running || !t.messages.some((m) => m.kind === 'assistant')); i++) {
      await new Promise((r) => setTimeout(r, 10));
      t = await api.projectChat.timeline.query({ projectId });
    }
    expect(t.messages.find((m) => m.kind === 'user')?.text).toBe('Make a dashboard from the hosting server.');
    await expect(api.projectChat.dashboard.mutate({ projectId, dashboardId: 'nope' })).rejects.toThrow(
      /no dashboard called nope/,
    );
  });

  it('declares the builder’s tools: reads read, saving asks first', () => {
    const tiers = Object.fromEntries(
      listProcedures()
        .filter((p) => p.path.startsWith('dashboardBuilder.'))
        .map((p) => [p.path, [p.meta?.tier, p.meta?.card ?? null]]),
    );
    expect(tiers).toEqual({
      'dashboardBuilder.catalog': ['read', null],
      'dashboardBuilder.sample': ['read', null],
      'dashboardBuilder.survey': ['read', null],
      'dashboardBuilder.preview': ['read', null],
      'dashboardBuilder.previewChange': ['read', null],
      'dashboardBuilder.build': ['confirm', 'dashboardBuilder.preview'],
      'dashboardBuilder.change': ['confirm', 'dashboardBuilder.previewChange'],
    });
  });
});
