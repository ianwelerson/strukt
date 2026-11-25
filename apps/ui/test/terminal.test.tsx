/**
 * The space's terminal dock (ADR 0064), end to end through the engine: it opens under the AI
 * view without leaving it, runs in the space's folder with its port, echoes what you type,
 * hides without stopping anything, and asks before closing a terminal that runs something.
 * xterm can't draw in jsdom, so a small stand-in records what it was given.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

/** Each stand-in terminal: what it showed, and a way to type into it. */
const shown: { out: string; type: (data: string) => void }[] = [];

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 100;
    rows = 24;
    options: Record<string, unknown>;
    private listeners = new Set<(d: string) => void>();
    private entry = {
      out: '',
      type: (data: string) => {
        for (const l of this.listeners) l(data);
      },
    };
    constructor(options: Record<string, unknown>) {
      this.options = options;
      shown.push(this.entry);
    }
    loadAddon() {}
    open(el: HTMLElement) {
      el.dataset.terminal = 'open';
    }
    write(data: string) {
      this.entry.out += data;
    }
    onData(l: (d: string) => void) {
      this.listeners.add(l);
      return { dispose: () => this.listeners.delete(l) };
    }
    focus() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));

let engine: TestEngine;
const slow = { timeout: 8000 };

beforeEach(() => {
  localStorage.clear();
  shown.length = 0;
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'expanded', home: 'expanded' },
    dialog: null,
    terminalDock: {},
    terminalTab: {},
    spaceOverview: {},
    features: { ...DEFAULT_FEATURES },
  });
  engine = startTestEngine();
});
afterEach(async () => {
  await engine.close();
});

async function openSpace(mode: 'ai' | 'editor' = 'ai') {
  await act(() => useWorkspace.getState().load());
  await act(() => useWorkspace.getState().setMode(engine.spaceId, mode));
  act(() => useUi.setState({ route: { space: engine.spaceId } }));
  render(<App />);
  await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
  return screen.findByRole('tablist', { name: 'Space view' }, slow);
}

describe('the terminal dock (ADR 0064)', () => {
  it("opens under the chat, in the space's folder with its port, and echoes what you type", async () => {
    const view = await openSpace('ai');
    await userEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    const dock = await screen.findByRole('region', { name: 'Terminal' }, slow);
    // Still the AI view: the terminal sits beside the chat, not in place of it.
    expect(within(view).getByRole('tab', { name: 'AI' }).getAttribute('aria-selected')).toBe('true');
    expect(engine.core.spaces.get(engine.spaceId).mode).toBe('ai');
    expect(screen.getByRole('button', { name: 'Terminal' }).getAttribute('aria-pressed')).toBe('true');

    const tabs = within(dock).getByRole('tablist', { name: 'Terminals' });
    await waitFor(() =>
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map((t) => t.textContent),
      ).toEqual(['zsh']),
    );
    const space = engine.core.spaces.get(engine.spaceId);
    expect(engine.ptys.opened).toEqual([
      {
        spaceId: engine.spaceId,
        cwd: space.worktreePath,
        env: expect.objectContaining({ STRUKT_SPACE_ID: engine.spaceId, STRUKT_PROCESS: 'terminal' }),
      },
    ]);

    // What you type goes to the shell, and what it prints comes back.
    await waitFor(() => expect(shown[0]?.out).toContain('$ '));
    act(() => shown[0]!.type('ls\r'));
    await waitFor(() => expect(shown[0]!.out).toContain('ran ls'));

    // A second terminal gets its own tab.
    await userEvent.click(within(dock).getByRole('button', { name: 'New terminal' }));
    await waitFor(() =>
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map((t) => t.textContent),
      ).toEqual(['zsh 1', 'zsh 2']),
    );
    expect(within(tabs).getByRole('tab', { name: 'zsh 2' }).getAttribute('aria-selected')).toBe('true');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('hides without stopping anything, and stays open across views', async () => {
    const view = await openSpace('ai');
    await userEvent.keyboard('{Control>}{Meta>}t{/Meta}{/Control}');
    await screen.findByRole('region', { name: 'Terminal' }, slow);
    await waitFor(() => expect(engine.ptys.list(engine.spaceId)).toHaveLength(1));

    // Overview and Editor keep the dock.
    await userEvent.click(within(view).getByRole('tab', { name: 'Overview' }));
    expect(screen.getByRole('region', { name: 'Terminal' })).toBeTruthy();

    // Hide: the dock goes, the terminal keeps running, and it comes back as it was.
    await userEvent.click(screen.getByRole('button', { name: 'Hide terminal' }));
    expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull();
    expect(engine.ptys.list(engine.spaceId)).toHaveLength(1);
    await userEvent.keyboard('{Control>}{Meta>}t{/Meta}{/Control}');
    await screen.findByRole('region', { name: 'Terminal' });
    expect(engine.ptys.opened).toHaveLength(1);
  });

  it('asks before closing a terminal that runs something, then stops it', async () => {
    await openSpace('ai');
    await userEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    const dock = await screen.findByRole('region', { name: 'Terminal' }, slow);
    await waitFor(() => expect(shown[0]?.out).toContain('$ '));
    act(() => shown[0]!.type('run node\r'));
    await waitFor(() => expect(engine.ptys.list(engine.spaceId)[0]?.running).toBe('node'));

    await userEvent.click(within(dock).getByRole('button', { name: 'Close zsh' }));
    let dialog = await screen.findByRole('dialog', { name: 'Close this terminal?' });
    expect(dialog.textContent).toContain('node is still running in it. Closing the terminal stops it');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(engine.ptys.list(engine.spaceId)).toHaveLength(1);

    await userEvent.click(within(dock).getByRole('button', { name: 'Close zsh' }));
    dialog = await screen.findByRole('dialog', { name: 'Close this terminal?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close terminal' }));
    await waitFor(() => expect(engine.ptys.list(engine.spaceId)).toEqual([]));
    // The last one closed: the dock goes with it.
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull());
  });

  it('closes an idle terminal at once', async () => {
    await openSpace('ai');
    await userEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    const dock = await screen.findByRole('region', { name: 'Terminal' }, slow);
    await waitFor(() => expect(engine.ptys.list(engine.spaceId)).toHaveLength(1));
    await userEvent.click(within(dock).getByRole('button', { name: 'New terminal' }));
    await waitFor(() => expect(engine.ptys.list(engine.spaceId)).toHaveLength(2));
    await userEvent.click(within(dock).getByRole('button', { name: 'Close zsh 2' }));
    await waitFor(() => expect(engine.ptys.list(engine.spaceId)).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('region', { name: 'Terminal' })).toBeTruthy();
  });

  it('works with the editor off for the project', async () => {
    engine.core.settings.set({
      key: 'editor.mode',
      value: 'off',
      scope: { scope: 'project', id: engine.projectId },
    });
    await openSpace('ai');
    await userEvent.click(await screen.findByRole('button', { name: 'Terminal' }, slow));
    await screen.findByRole('region', { name: 'Terminal' }, slow);
    await waitFor(() => expect(engine.ptys.list(engine.spaceId)).toHaveLength(1));
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
  });
});
