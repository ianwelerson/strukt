/**
 * The dashboard builder's chat in the Dashboards tab, end to end on the fake agent: a whole
 * build session reads short and shows each thing once, the chat is kept per dashboard across
 * closing the panel and leaving the tab, a new dashboard's chat goes with the dashboard it built,
 * and Clear chat starts over after you confirm.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpCaller } from '@strukt/core';
import type { AgentEvent, HostTool } from '@strukt/providers';
import { defaultFakeScript, type FakeScript } from '@strukt/providers/testing';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
const slow = { timeout: 15_000 };

const SOURCE = {
  server: 'hosting',
  tool: 'list_deployments',
  args: { limit: 20 },
  read: { from: 'structured', path: '$.deployments' },
};
const SPEC = {
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  sources: { deploys: SOURCE },
  widgets: [
    {
      id: 'failed',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'deploys', filter: { state: 'ERROR' }, reduce: 'count' },
      props: { label: 'Failed deploys', value: 'value' },
    },
  ],
};
const OPTIONS = {
  question: 'Which dashboard should I plan?',
  style: 'cards',
  multiple: true,
  options: [
    {
      id: 'deploys',
      title: 'Deploys',
      detail: 'Failed and recent deploys',
      why: '1 of 2 deploys failed',
      widgets: ['stat'],
      fields: ['state'],
      tools: ['hosting/list_deployments'],
    },
    {
      id: 'apps',
      title: 'Deploys by app',
      detail: 'Deploys per app',
      why: 'Two apps deploy',
      widgets: ['bar'],
      fields: ['app'],
      tools: ['hosting/list_deployments'],
    },
  ],
};

let n = 0;
async function* call(tools: readonly HostTool[], name: string, args: Record<string, unknown>) {
  const id = `t${++n}`;
  yield { type: 'tool_use', id, name: `mcp__strukt__${name}`, input: args } as AgentEvent;
  const out = await tools.find((t) => t.name === name)!.run(args);
  yield { type: 'tool_result', toolUseId: id, ok: !out.isError, output: out.text } as AgentEvent;
}

/** The builder on the fake agent: servers, options, a follow-up, then the plan. */
const script: FakeScript = async function* (turn) {
  const tools = turn.session.options.hostTools?.tools;
  if (!tools || !/dashboard builder/.test(turn.session.options.instructions ?? ''))
    return yield* defaultFakeScript(turn);
  const said = turn.message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, '');
  const last = said.trim().split('\n').pop()!;
  const projectId = engine!.projectId;
  if (/<dashboard>/.test(said)) {
    yield* call(tools, 'server_states', {});
    yield* call(tools, 'dashboardBuilder_catalog', {});
    yield* call(tools, 'dashboardBuilder_sample', { projectId, source: SOURCE });
    yield { type: 'text', text: 'Hosting is ready. Pick what to watch.' };
    // The same options twice, as a retried call: one card shows.
    yield* call(tools, 'offer_choices', OPTIONS);
    yield* call(tools, 'offer_choices', OPTIONS);
    return;
  }
  if (last === 'Deploys') {
    yield* call(tools, 'offer_choices', {
      question: 'Which period?',
      style: 'chips',
      options: [
        { id: '7d', title: 'Last 7 days' },
        { id: '30d', title: 'Last 30 days' },
      ],
    });
    return;
  }
  if (last === 'Last 7 days') {
    yield* call(tools, 'dashboardBuilder_sample', { projectId, source: SOURCE });
    yield* call(tools, 'dashboardBuilder_build', { projectId, spec: SPEC });
    return;
  }
  if (/<dashboard id=/.test(said) && /Change the dashboard/.test(last)) {
    yield { type: 'text', text: 'What should change?' };
    return;
  }
  yield { type: 'text', text: `Noted: ${last}` };
};

const mcp: McpCaller = {
  server: (_p, id) => (id === 'hosting' ? { key: id, displayName: 'Hosting', enabled: true } : null),
  listTools: async () => [{ name: 'list_deployments', annotations: { readOnlyHint: true } }],
  callTool: async () => ({
    text: '',
    structured: {
      deployments: [
        { id: 'a', state: 'READY', app: 'web' },
        { id: 'b', state: 'ERROR', app: 'api' },
      ],
    },
  }),
};

beforeEach(async () => {
  engine = await startTestEngine({ fake: { script }, dashboardsMcp: mcp });
  act(() => useUi.setState({ route: { project: engine!.projectId, tab: 'dashboards' } }));
  await act(() => useWorkspace.getState().load());
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

const panel = () => screen.findByRole('complementary', { name: 'Dashboard builder' }, slow);
const userTexts = (el: HTMLElement) =>
  [...el.querySelectorAll('[class*="_user_"]')].map((m) => m.textContent);

describe('the dashboard builder chat', () => {
  it('builds a dashboard in a short session that shows each thing once', slow, async () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /New dashboard/ }, slow));
    const p = await panel();
    const cards = await within(p).findByRole('group', { name: 'Which dashboard should I plan?' }, slow);
    // Opened once, even with the panel mounted twice: one start, one set of options.
    expect(userTexts(p)).toEqual(['Suggest dashboards from my servers.']);
    expect(within(p).getAllByRole('group', { name: 'Which dashboard should I plan?' })).toHaveLength(1);
    // What it looked at, in plain words, with no tool names.
    expect(within(p).getByText(/Looked at/).textContent).toBe(
      'Looked at server states, widgets, sample data',
    );
    expect(within(p).getAllByText('Builder').length).toBeGreaterThan(0);

    await userEvent.click(within(cards).getByRole('button', { name: /^DeploysFailed/ }));
    await userEvent.click(within(cards).getByRole('button', { name: 'Plan this one' }));
    const chips = await within(p).findByRole('group', { name: 'Which period?' }, slow);
    await userEvent.click(within(chips).getByRole('button', { name: 'Last 7 days' }));
    const plan = await within(p).findByRole('group', { name: 'Dashboard plan: Deploys' }, slow);
    // Each pick shows on its card, never again as a message.
    expect(userTexts(p)).toEqual(['Suggest dashboards from my servers.']);
    expect(within(chips).getByRole('button', { name: 'Last 7 days' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(p.textContent).not.toContain('undefined');

    await userEvent.click(within(plan).getByRole('button', { name: 'Build it' }));
    await waitFor(() => expect(engine!.core.dashboardFiles.get(engine!.projectId, 'deploys')).not.toBeNull());
    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Dashboard builder' })).toBeNull(),
    );
    expect(document.body.textContent).not.toContain('after you confirmed it');

    // The new dashboard's chat went with it: Change with AI goes on from the build.
    expect(engine!.home.builder(engine!.projectId).timeline().messages).toEqual([]);
    await userEvent.click(await screen.findByRole('button', { name: 'Change with AI' }, slow));
    const again = await panel();
    expect(within(again).getByText('Change Deploys')).toBeTruthy();
    expect(await within(again).findByRole('group', { name: 'Dashboard plan: Deploys' }, slow)).toBeTruthy();
    // It has history, so it doesn't start over.
    expect(userTexts(again)).toEqual(['Suggest dashboards from my servers.']);
    expect(document.body.textContent).not.toContain('undefined');
  });

  it(
    'keeps a dashboard’s chat when the panel closes or the tab changes, and clears it on request',
    slow,
    async () => {
      engine!.core.dashboardFiles.save(engine!.projectId, SPEC);
      render(<App />);
      await userEvent.click(await screen.findByRole('button', { name: 'Change with AI' }, slow));
      let p = await panel();
      expect(await within(p).findByText('What should change?', {}, slow)).toBeTruthy();
      await userEvent.type(
        within(p).getByRole('textbox', { name: 'Message the dashboard builder' }),
        'Add uptime{Enter}',
      );
      expect(await within(p).findByText('Noted: Add uptime', {}, slow)).toBeTruthy();

      // Closed and opened again: the same chat, nothing new started.
      await userEvent.click(within(p).getByRole('button', { name: 'Close the builder' }));
      await waitFor(() =>
        expect(screen.queryByRole('complementary', { name: 'Dashboard builder' })).toBeNull(),
      );
      await userEvent.click(screen.getByRole('button', { name: 'Change with AI' }));
      p = await panel();
      expect(await within(p).findByText('Noted: Add uptime', {}, slow)).toBeTruthy();
      expect(userTexts(p)).toEqual(['Change the dashboard Deploys.', 'Add uptime']);

      // Leaving the tab and coming back: the panel is still open, with its history.
      act(() => useUi.getState().go({ project: engine!.projectId, tab: 'chat' }));
      await waitFor(() =>
        expect(screen.queryByRole('complementary', { name: 'Dashboard builder' })).toBeNull(),
      );
      act(() => useUi.getState().go({ project: engine!.projectId, tab: 'dashboards' }));
      p = await panel();
      expect(await within(p).findByText('Noted: Add uptime', {}, slow)).toBeTruthy();
      expect(userTexts(p)).toEqual(['Change the dashboard Deploys.', 'Add uptime']);

      // Clear chat asks first, then starts over.
      await userEvent.click(within(p).getByRole('button', { name: 'Clear chat' }));
      const ask = await screen.findByRole('dialog', { name: 'Clear this chat?' });
      expect(ask.textContent).toContain('The dashboard stays as it is.');
      await userEvent.click(within(ask).getByRole('button', { name: 'Keep it' }));
      expect(within(p).getByText('Noted: Add uptime')).toBeTruthy();
      await userEvent.click(within(p).getByRole('button', { name: 'Clear chat' }));
      await userEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', { name: 'Clear chat' }),
      );
      await waitFor(() => expect(within(p).queryByText('Noted: Add uptime')).toBeNull());
      expect(await within(p).findByText('What should change?', {}, slow)).toBeTruthy();
      expect(userTexts(p)).toEqual(['Change the dashboard Deploys.']);
      expect(engine!.core.dashboardFiles.get(engine!.projectId, 'deploys')!.widgets).toHaveLength(1);
      expect(document.body.textContent).not.toContain('undefined');
    },
  );
});
