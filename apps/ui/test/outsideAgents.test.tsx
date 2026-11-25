/**
 * Settings › Connections › Outside agents (D34.4): the card for Strukt as a local MCP server,
 * with what outside agents can do, the command to copy and the switch, off by default.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { OUTSIDE_COMMAND } from '../src/connections/OutsideAgents';
import { useUi } from '../src/store';
import { useWork } from '../src/work/useWork';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 8000 };

const reset = () => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'connections',
    sidebar: { space: 'rail' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useWork.setState({ board: null, integrations: null, error: null, toast: null });
};

const card = async () => {
  const section = await screen.findByRole('region', { name: 'Outside agents' }, slow);
  return within(section).getByRole('region', { name: 'Strukt as an MCP server' });
};

describe('on sample data', () => {
  beforeEach(reset);

  it('says what outside agents can do and starts off', async () => {
    render(<App />);
    const c = await card();
    expect(c.textContent).toContain(OUTSIDE_COMMAND);
    expect(c.textContent).toContain('message it once you allow that in Needs you');
    expect(c.textContent).toContain('Off');
    const toggle = within(c).getByRole('switch', { name: 'Let outside agents in' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(within(c).getByRole('button', { name: 'Copy command' })).toBeTruthy();
    expect(c.textContent).toContain('No outside agent has called yet');
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('with the engine', () => {
  let engine: TestEngine;
  beforeEach(() => {
    reset();
    engine = startTestEngine({ mode: 'ai' });
  });
  afterEach(async () => {
    await engine.close();
  });

  it('lists the agents that called lately', async () => {
    engine.core.events.append({ type: 'outside.called', data: { tool: 'spaces_list', tier: 'read' } });
    engine.core.events.append({
      type: 'outside.called',
      data: { tool: 'spaces_list', tier: 'read', agent: 'Editor agent' },
    });
    engine.core.events.append({
      type: 'outside.called',
      data: { tool: 'spaces_message', tier: 'confirm', agent: 'Editor agent' },
    });
    render(<App />);
    const c = await card();
    await waitFor(
      () =>
        expect(c.textContent).toContain(
          'Editor agent (2 calls, last just now), An agent with no name (1 call, last just now)',
        ),
      slow,
    );
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('turns the server on through the setting', async () => {
    render(<App />);
    const c = await card();
    await userEvent.click(within(c).getByRole('switch', { name: 'Let outside agents in' }));
    await waitFor(() => expect(engine.core.settings.get()['advanced.mcpServer']).toBe(true), slow);
    expect(c.textContent).toContain('On');
  });
});
