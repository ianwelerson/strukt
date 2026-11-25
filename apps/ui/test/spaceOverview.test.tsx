/**
 * The space Overview, beside Editor and AI: the agent's tasks read from its to-do list, and the
 * page end to end through the real engine (the timeline from the event log, where the space
 * stands, what runs), with no "undefined" anywhere.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import type { Entry } from '../src/ai/types';
import { useUi } from '../src/store';
import { agentTasks, ago } from '../src/views/SpaceOverview';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 8000 };

const todo = (seq: number, todos: unknown): Entry => ({
  seq,
  chapterId: 'c',
  turnId: 't',
  kind: 'tool_use',
  text: 'Updated the to-do list',
  data: { id: `tu${seq}`, name: 'TodoWrite', input: { todos } },
  at: 0,
});

describe('agentTasks', () => {
  it('reads the newest to-do list the agent wrote', () => {
    const entries = [
      todo(1, [{ content: 'Old', status: 'pending' }]),
      { ...todo(2, []), kind: 'assistant' as const, data: {} },
      todo(3, [
        { content: 'Count calls', status: 'completed' },
        { content: 'Share counters', status: 'in_progress' },
        { content: 'Open a draft PR', status: 'pending' },
        { content: '  ', status: 'pending' },
      ]),
    ];
    expect(agentTasks(entries)).toEqual([
      { text: 'Count calls', state: 'done' },
      { text: 'Share counters', state: 'now' },
      { text: 'Open a draft PR', state: 'todo' },
    ]);
  });

  it('is null when the agent never made one', () => {
    expect(agentTasks([])).toBeNull();
    expect(agentTasks([todo(1, 'not a list')])).toBeNull();
  });

  it('says when something happened in plain words', () => {
    const now = new Date(2026, 10, 17, 12, 0).getTime();
    expect(ago(now - 20_000, now)).toBe('just now');
    expect(ago(now - 12 * 60_000, now)).toBe('12m ago');
    expect(ago(now - 3 * 3_600_000, now)).toBe('3h ago');
  });
});

describe('the Overview', () => {
  let engine: TestEngine;
  beforeEach(() => {
    localStorage.clear();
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
    engine = startTestEngine({ mode: 'ai' });
  });
  afterEach(async () => {
    await engine.close();
  });

  it('opens from the space switch with its timeline and where it stands', async () => {
    const events = engine.core.events;
    const on = { subjectType: 'space', subjectId: engine.spaceId };
    events.append({ ...on, type: 'checks.finished', data: { status: 'passed', sha: 'a1f9c02ffff' } });
    events.append({ ...on, type: 'governor.froze', data: { label: 'Test watcher' } });
    render(<App />);
    act(() => useUi.setState({ route: { space: engine.spaceId } }));
    await userEvent.click(await screen.findByRole('tab', { name: 'Overview' }, slow));

    const page = await screen.findByRole('region', { name: 'Overview' }, slow);
    const timeline = await within(page).findByRole('region', { name: 'Timeline' }, slow);
    expect(await within(timeline).findByText('Paused Test watcher to free memory', {}, slow)).toBeTruthy();
    expect(within(timeline).getByText('Checks passed at a1f9c02')).toBeTruthy();
    expect(within(page).getByRole('region', { name: 'Where it stands' })).toBeTruthy();
    expect(within(page).getByRole('region', { name: 'Running here' })).toBeTruthy();
    expect(page.textContent).not.toContain('undefined');

    // Back to the conversation from the same switch.
    await userEvent.click(screen.getByRole('tab', { name: 'AI' }));
    expect(screen.queryByRole('region', { name: 'Overview' })).toBeNull();
    expect(useUi.getState().spaceOverview[engine.spaceId]).toBe(false);
  });

  it('shows quiet loading lines until the conversation is read', async () => {
    const bridge = window.strukt!;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const query = bridge.query.bind(bridge);
    window.strukt = {
      ...bridge,
      query: (async (path: string, input?: unknown) => {
        if (path === 'ai.timeline') await held;
        return query(path as never, input);
      }) as typeof bridge.query,
    };
    try {
      useUi.setState({ spaceOverview: { [engine.spaceId]: true } });
      render(<App />);
      act(() => useUi.setState({ route: { space: engine.spaceId } }));
      const page = await screen.findByRole('region', { name: 'Overview' }, slow);
      expect(await within(page).findByRole('status', { name: 'Loading the space' }, slow)).toBeTruthy();
      release();
      await waitFor(
        () => expect(within(page).queryByRole('status', { name: 'Loading the space' })).toBeNull(),
        slow,
      );
    } finally {
      release();
      window.strukt = bridge;
    }
  });
});
