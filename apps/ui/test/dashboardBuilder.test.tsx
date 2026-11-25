import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpCaller } from '@strukt/core';
import { dashboardApprovals } from '@strukt/db';
import type { AgentEvent, HostTool } from '@strukt/providers';
import { defaultFakeScript, type FakeScript } from '@strukt/providers/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { startDashboardChat } from '../src/project/ProjectChat';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
const slow = { timeout: 15_000 };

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

/** A dashboard whose second source is a lookup its server doesn't mark either way. */
const INCIDENTS = {
  ...SPEC,
  id: 'incidents',
  title: 'Incidents',
  sources: {
    deploys: SOURCE,
    incidents: {
      server: 'hosting',
      tool: 'list_incidents',
      read: { from: 'structured', path: '$.incidents' },
    },
  },
  widgets: [
    STAT,
    { ...LIST, data: { source: 'incidents', limit: 10 }, props: { label: 'Open incidents', title: 'id' } },
  ],
};

async function* callTool(tools: readonly HostTool[], name: string, args: Record<string, unknown>, n: number) {
  yield { type: 'tool_use', id: `d${n}`, name: `mcp__strukt__${name}`, input: args } as AgentEvent;
  const out = await tools.find((t) => t.name === name)!.run(args);
  yield { type: 'tool_result', toolUseId: `d${n}`, ok: !out.isError, output: out.text } as AgentEvent;
}

/** The project chat on the fake agent: samples, then proposes a dashboard or a change. */
const script: FakeScript = async function* (turn) {
  const tools = turn.session.options.hostTools?.tools;
  if (!tools) return yield* defaultFakeScript(turn);
  const projectId = /\[([^\]]+)\], built from Home/.exec(turn.session.options.instructions ?? '')?.[1];
  const said = turn.message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, '');
  if (projectId && /dashboard of deploys/.test(said)) {
    yield* callTool(tools, 'dashboardBuilder_sample', { projectId, source: SOURCE }, 1);
    yield* callTool(tools, 'dashboardBuilder_build', { projectId, spec: SPEC }, 2);
    yield { type: 'text', text: 'The card shows the plan.' };
    return;
  }
  if (projectId && /dashboard of incidents/.test(said)) {
    yield* callTool(tools, 'dashboardBuilder_build', { projectId, spec: INCIDENTS }, 1);
    yield { type: 'text', text: 'The card shows the plan. Incidents ask first.' };
    return;
  }
  if (projectId && /add uptime/.test(said)) {
    yield* callTool(
      tools,
      'dashboardBuilder_change',
      {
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
      },
      1,
    );
    yield { type: 'text', text: 'The card shows the change.' };
    return;
  }
  yield { type: 'text', text: 'What would you like to see?' };
};

const mcp: McpCaller = {
  server: (_p, id) => (id === 'hosting' ? { key: id, displayName: 'Hosting', enabled: true } : null),
  listTools: async () => [
    { name: 'list_deployments', annotations: { readOnlyHint: true } },
    { name: 'get_uptime', annotations: { readOnlyHint: true } },
    { name: 'list_incidents' },
  ],
  callTool: async (_p, _s, tool) =>
    tool === 'get_uptime'
      ? { text: '', structured: { uptime: 0.999 } }
      : {
          text: '',
          structured: {
            deployments: [
              { id: 'dpl-7a1', state: 'READY', app: 'web', url: 'https://example.com/d/7a1' },
              { id: 'dpl-7a2', state: 'ERROR', app: 'api', url: 'https://example.com/d/7a2' },
            ],
          },
        },
};

beforeEach(async () => {
  engine = await startTestEngine({ fake: { script }, dashboardsMcp: mcp });
  act(() => useUi.setState({ route: { project: engine!.projectId, tab: 'chat' } }));
  await act(() => useWorkspace.getState().load());
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

const approvals = () => engine!.core.database.db.select().from(dashboardApprovals).all();

async function ask(text: string) {
  render(<App />);
  const box = await screen.findByRole('textbox', { name: "Message web's chat" });
  await userEvent.type(box, `${text}{Enter}`);
}

describe('building dashboards in the project chat', () => {
  it(
    'shows a Dashboard plan card with the real widgets on the sampled rows, and builds on Build it',
    slow,
    async () => {
      await ask('Make a dashboard of deploys');
      const card = await screen.findByRole('group', { name: 'Dashboard plan: Deploys' }, slow);
      expect(within(card).getByText(/2 widgets, 1 call every 5 min, no AI to refresh/)).toBeTruthy();
      // The real widgets, drawn from the sample: one failed deploy, two recent ones.
      const stat = card.querySelector('[data-widget="failed"]')!;
      expect(stat.textContent).toContain('1');
      expect(card.querySelector('[data-widget="recent"]')!.textContent).toContain('dpl-7a2');
      // Every call that building approves.
      expect(card.querySelector('[data-call="deploys"]')!.textContent).toContain('hosting/list_deployments');
      expect(document.body.textContent).not.toContain('undefined');
      expect(engine!.core.dashboardFiles.list(engine!.projectId)).toEqual([]);

      await userEvent.click(within(card).getByRole('button', { name: 'Build it' }));
      await waitFor(() =>
        expect(engine!.core.dashboardFiles.get(engine!.projectId, 'deploys')).not.toBeNull(),
      );
      expect(approvals().map((a) => a.sourceId)).toEqual(['deploys']);
      expect(await within(card).findByText(/Built "Deploys"/)).toBeTruthy();
      await userEvent.click(within(card).getByRole('button', { name: /Open dashboard/ }));
      expect(useUi.getState().route).toEqual({ project: engine!.projectId, tab: 'dashboards' });
    },
  );

  it('marks an unmarked lookup Asks first, unsampled, and says it waits after Build it', slow, async () => {
    await ask('Make a dashboard of incidents');
    const card = await screen.findByRole('group', { name: 'Dashboard plan: Incidents' }, slow);
    const call = card.querySelector('[data-call="incidents"]')!;
    expect(call.textContent).toContain('Asks first');
    expect(call.textContent).toContain('not marked read-only, so not sampled');
    expect(within(card).getByText(/1 of 2 tools are marked read-only by the server/)).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Build it' }));
    expect(await within(card).findByText(/1 call asks/, undefined, slow)).toBeTruthy();
    expect(approvals().map((a) => a.sourceId)).toEqual(['deploys']);
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('saves nothing on Not now', slow, async () => {
    await ask('Make a dashboard of deploys');
    const card = await screen.findByRole('group', { name: 'Dashboard plan: Deploys' }, slow);
    await userEvent.click(within(card).getByRole('button', { name: 'Not now' }));
    expect(await within(card).findByText(/Declined/)).toBeTruthy();
    expect(engine!.core.dashboardFiles.list(engine!.projectId)).toEqual([]);
    expect(approvals()).toEqual([]);
  });

  it('shows a change as added, removed and changed widgets and applies it on Apply', slow, async () => {
    engine!.core.dashboardFiles.save(engine!.projectId, SPEC);
    await ask('add uptime and drop failed');
    const card = await screen.findByRole('group', { name: 'Change to Deploys' }, slow);
    const rows = [...card.querySelectorAll('[data-widget-row]')].map((r) => r.textContent);
    expect(rows[0]).toMatch(/^\+ StatUptime/);
    expect(rows[1]).toMatch(/^~ ListLatest deploys/);
    expect(rows[1]).toContain('was Recent deploys');
    expect(rows[2]).toMatch(/^− StatFailed deploys/);
    expect(card.querySelector('[data-call="uptime"]')!.textContent).toContain('new');
    expect(document.body.textContent).not.toContain('undefined');
    // Nothing changes before you apply it.
    expect(engine!.core.dashboardFiles.get(engine!.projectId, 'deploys')!.widgets).toHaveLength(2);
    await userEvent.click(within(card).getByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(engine!.core.dashboardFiles.get(engine!.projectId, 'deploys')!.widgets.map((w) => w.id)).toEqual(
        ['recent', 'uptime'],
      ),
    );
    expect(
      approvals()
        .map((a) => a.sourceId)
        .sort(),
    ).toEqual(['deploys', 'uptime']);
  });

  it('opens the chat with a dashboard conversation from Build with AI', slow, async () => {
    act(() => useUi.setState({ route: { project: engine!.projectId, tab: 'dashboards' } }));
    render(<App />);
    await act(() => startDashboardChat(engine!.projectId, { serverId: 'hosting' }));
    expect(useUi.getState().route).toEqual({ project: engine!.projectId, tab: 'chat' });
    expect(await screen.findByText('Make a dashboard from the hosting server.', {}, slow)).toBeTruthy();
  });

  it(
    'opens the builder in the Dashboards tab from Change with AI, never the project chat',
    slow,
    async () => {
      engine!.core.dashboardFiles.save(engine!.projectId, SPEC);
      act(() => useUi.setState({ route: { project: engine!.projectId, tab: 'dashboards' } }));
      render(<App />);
      await userEvent.click(await screen.findByRole('button', { name: 'Change with AI' }, slow));
      const panel = await screen.findByRole('complementary', { name: 'Dashboard builder' }, slow);
      expect(within(panel).getByText('Change Deploys')).toBeTruthy();
      expect(await within(panel).findByText('Change the dashboard Deploys.', {}, slow)).toBeTruthy();
      // It stays on the tab, and the project chat has none of it.
      expect(useUi.getState().route).toEqual({ project: engine!.projectId, tab: 'dashboards' });
      const chat = engine!.home.project(engine!.projectId).timeline();
      expect(chat.messages.some((m) => m.text.includes('Change the dashboard'))).toBe(false);
      expect(document.body.textContent).not.toMatch(/undefined/);
    },
  );
});
