/**
 * A space's status line (D34.2): muted under its name in the sidebar row and in the switcher,
 * and updated when its agent changes it.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 8000 };

const reset = () => {
  localStorage.clear();
  window.innerWidth = 1440;
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'expanded', home: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    spaceOverview: {},
    features: { ...DEFAULT_FEATURES },
  });
};

describe('on sample data', () => {
  beforeEach(reset);

  it('shows the line under the name in the sidebar and in the switcher', async () => {
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const row = within(nav).getByRole('button', { name: /^Yearly price shown as monthly/ });
    expect(row.textContent).toContain('Tests for the toggle');
    // A space without one keeps its state word.
    const plain = within(nav).getByRole('button', { name: /^Plan limits on the pricing page/ });
    expect(plain.textContent).not.toContain('undefined');
    act(() => useUi.getState().setSwitcher(true));
    const option = await screen.findByRole('option', { name: /Yearly price shown as monthly/ });
    expect(option.textContent).toContain('Tests for the toggle');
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

  it('reads the new line when the agent sets it, and shows it in the switcher', async () => {
    render(<App />);
    const line = () => useWorkspace.getState().spaces.find((x) => x.id === engine.spaceId)?.statusLine;
    act(() => {
      engine.core.spaces.setStatusLine(
        { spaceId: engine.spaceId, text: 'Wiring the export button' },
        'agent',
      );
    });
    await waitFor(() => expect(line()).toBe('Wiring the export button'), slow);
    act(() => useUi.getState().setSwitcher(true));
    expect(
      (await screen.findByRole('option', { name: /Wiring the export button/ }, slow)).textContent,
    ).toContain('Wiring the export button');
    act(() => {
      engine.core.spaces.setStatusLine({ spaceId: engine.spaceId, text: '' }, 'agent');
    });
    await waitFor(() => expect(line()).toBeUndefined(), slow);
  });
});
