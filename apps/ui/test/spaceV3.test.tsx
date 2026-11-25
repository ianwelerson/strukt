/**
 * Window v3's space screen: the side panel's tabs, Take over's rule, the gated Mark ready, and the
 * Vibe coder's running app with its confirm.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES, SECURITY_CHECK_REQUEST } from '@strukt/shared/browser';
import { TooltipProvider } from '@strukt/ui-kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { takeOverShown } from '../src/ai/AiSpace';
import { MarkReady } from '../src/review/HeaderActions';
import { useWorkspace } from '../src/data/workspace';
import { VibeAppRunning } from '../src/views/SpaceOverview';
import { SpaceStateCard, stateBoard } from '../src/views/SpaceStateCard';
import { stepWords } from '../src/views/SpaceRow';
import { useUi } from '../src/store';
import { useTravel } from '../src/travel/useTravel';
import { usePrefs } from '../src/data/prefs';
import { useSignIns } from '../src/data/spaceState';

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1440;
  useUi.setState({
    route: { space: 'yearly' },
    sidebar: {},
    focus: false,
    peek: false,
    narrow: false,
    sheetOpen: false,
    panelHidden: false,
    spaceOverview: {},
    features: { ...DEFAULT_FEATURES },
  });
});

const setMode = (mode: 'ai' | 'editor') =>
  act(() =>
    useWorkspace.setState({
      spaces: useWorkspace.getState().spaces.map((s) => (s.id === 'yearly' ? { ...s, mode } : s)),
    }),
  );

describe('the side panel', () => {
  it('has AI, Changes and Checks in Editor, opening on AI', () => {
    setMode('editor');
    render(<App />);
    const tabs = screen.getByRole('tablist', { name: 'Side panel' });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual(['AI', 'Changes', 'Checks']);
    const ai = within(tabs).getByRole('tab', { name: 'AI' });
    expect(ai.getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById(ai.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('tabpanel');
  });

  it('has Changes and Checks in AI, opening on Changes, and switches to Checks', async () => {
    setMode('ai');
    render(<App />);
    const tabs = screen.getByRole('tablist', { name: 'Side panel' });
    expect(within(tabs).queryByRole('tab', { name: 'AI' })).toBeNull();
    expect(
      within(tabs)
        .getByRole('tab', { name: /^Changes/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
    await userEvent.click(within(tabs).getByRole('tab', { name: 'Checks' }));
    expect(within(tabs).getByRole('tab', { name: 'Checks' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('complementary', { name: 'Changes' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Close the side panel' }));
    expect(screen.queryByRole('tablist', { name: 'Side panel' })).toBeNull();
    setMode('editor');
  });
});

describe('a narrow bar', () => {
  it('keeps the view switch and the title apart, and at 860 px moves the PR into More with a dot', async () => {
    window.innerWidth = 860;
    try {
      render(<App />);
      await waitFor(() => expect(useWorkspace.getState().source).toBe('sample'));
      act(() => useWorkspace.setState({ source: 'engine' }));
      const more = screen.getByRole('button', { name: 'More for this space' });
      expect(more.className).toMatch(/hasDot/);
      await userEvent.click(more);
      expect(await screen.findByRole('menuitem', { name: /Pull request/ })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
    } finally {
      window.innerWidth = 1440;
      useWorkspace.setState({ source: 'sample' });
    }
  });
});

describe('state boards', () => {
  const base = { id: 'x', projectId: 'web', title: 'X', branch: 'x' } as const;
  const eng = (status: string, extra: Record<string, unknown> = {}) =>
    ({
      status,
      base: 'main',
      stackedOn: null,
      environmentId: null,
      worktreePath: null,
      portStart: null,
      setupStep: null,
      setupError: null,
      createdAt: 0,
      ...extra,
    }) as const;
  it('pick the board for each state', () => {
    expect(stateBoard({ status: 'setup', engine: eng('setting_up') })).toBe('setup');
    expect(stateBoard({ status: 'blocked', engine: eng('blocked') })).toBe('failed');
    expect(stateBoard({ status: 'idle', engine: eng('archived') })).toBe('archived');
    expect(stateBoard({ status: 'done' })).toBe('merged');
    expect(stateBoard({ status: 'working' })).toBeNull();
  });
  it('say setting up with its step, setup failed with Retry setup, archived with Restore, merged with New PR', () => {
    const { rerender } = render(
      <SpaceStateCard
        space={{ ...base, status: 'setup', engine: eng('setting_up', { setupStep: 'dependencies' }) }}
      />,
    );
    expect(screen.getByRole('region', { name: 'Setting up' }).textContent).toContain('Cloning dependencies');
    expect(screen.getByText('Step 3 of 6')).toBeTruthy();
    rerender(
      <SpaceStateCard
        space={{
          ...base,
          status: 'blocked',
          engine: eng('blocked', { setupError: 'pnpm install exited with 1' }),
        }}
      />,
    );
    expect(screen.getByText('pnpm install exited with 1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry setup' })).toBeTruthy();
    rerender(<SpaceStateCard space={{ ...base, status: 'idle', engine: eng('archived') }} />);
    expect(
      screen.getByText(
        'Its uncommitted work and branch are kept. Restore makes a new folder with new ports.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy();
    rerender(
      <SpaceStateCard space={{ ...base, status: 'done', engine: eng('done', { pr: { key: '#49' } }) }} />,
    );
    expect(screen.getByRole('region', { name: 'Merged' }).textContent).toContain('PR #49 merged.');
    expect(screen.getByRole('button', { name: 'New PR' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });
  it('open a set-up-less space on its Overview, with AI and Editor waiting', () => {
    const before = useWorkspace.getState().spaces;
    act(() =>
      useWorkspace.setState({
        spaces: useWorkspace
          .getState()
          .spaces.map((s) => (s.id === 'yearly' ? { ...s, status: 'blocked', engine: eng('blocked') } : s)),
      }),
    );
    render(<App />);
    const tabs = screen.getByRole('tablist', { name: 'Space view' });
    expect(within(tabs).getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
    expect(within(tabs).getByRole('tab', { name: 'AI' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('region', { name: 'Setup failed' })).toBeTruthy();
    act(() => useWorkspace.setState({ spaces: before }));
  });
});

describe('a sample space before its setup', () => {
  it('opens a failed or running setup on its Overview board, read from the space status', () => {
    for (const [id, board] of [
      ['export', 'Setup failed'],
      ['invite', 'Setting up'],
    ] as const) {
      useUi.setState({ route: { space: id } });
      const { unmount } = render(<App />);
      const tabs = screen.getByRole('tablist', { name: 'Space view' });
      expect(within(tabs).getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
      expect(within(tabs).getByRole('tab', { name: 'AI' }).getAttribute('aria-disabled')).toBe('true');
      expect(screen.getByRole('region', { name: board })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Show the side panel' })).toBeNull();
      unmount();
    }
  });
});

describe('Where it stands', () => {
  const stands = (id: string) => {
    useUi.setState({ route: { space: id }, spaceOverview: { [id]: true } });
    const { unmount } = render(<App />);
    const text = screen.getByRole('region', { name: 'Where it stands' }).textContent ?? '';
    unmount();
    return text;
  };
  it('says the bar’s state: a space that waits on you, a paused one and a failed setup', () => {
    expect(stands('limits')).toMatch(/NowNeeds you.*Waits onYou/i);
    expect(stands('governor')).toMatch(/NowPaused for memory.*Waits onFree memory/i);
    expect(stands('export')).toMatch(/NowSetup failed.*Waits onYou/i);
    expect(stands('yearly')).toMatch(/NowWorking.*Waits onNothing/i);
    expect(stands('touch')).toMatch(/NowIn review.*Waits onReviewers and CI/i);
  });
});

describe('the space row’s step words', () => {
  it('say a merged space finished all its steps in one phrase, like the others', () => {
    expect(stepWords({ status: 'done' })).toEqual({ now: 'All 5 steps done', of: null });
    expect(stepWords({ status: 'working' }).of).toMatch(/^Step \d of 5$/);
  });
});

describe('a space that can’t be worked on', () => {
  const actions = ['Run checks', 'Review changes', 'Open draft PR', 'Check the PR now'];
  it('shows where a failed setup stands, with none of the actions that need a ready space', () => {
    useUi.setState({ route: { space: 'export' }, spaceOverview: { export: true } });
    render(<App />);
    expect(screen.getByRole('region', { name: 'Setup failed' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Where it stands' })).toBeTruthy();
    for (const name of actions) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Pull request' })).toBeNull();
  });
  it('offers only Restore once archived', () => {
    const before = useWorkspace.getState();
    const yearly = before.spaces.find((s) => s.id === 'yearly')!;
    const archived = {
      ...yearly,
      status: 'idle' as const,
      engine: {
        status: 'archived',
        base: 'main',
        stackedOn: null,
        environmentId: null,
        worktreePath: null,
        portStart: null,
        setupStep: null,
        setupError: null,
        createdAt: 0,
      },
    } as unknown as typeof yearly;
    act(() =>
      useWorkspace.setState({
        spaces: before.spaces.filter((s) => s.id !== 'yearly'),
        archived: [archived],
      }),
    );
    useUi.setState({ spaceOverview: { yearly: true } });
    render(<App />);
    expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Where it stands' })).toBeNull();
    for (const name of actions) expect(screen.queryByRole('button', { name })).toBeNull();
    act(() => useWorkspace.setState({ spaces: before.spaces, archived: before.archived }));
  });
});

describe('Usage today on the Overview', () => {
  it('names its link for what it opens: the whole app’s usage', async () => {
    useUi.setState({ spaceOverview: { yearly: true } });
    render(<App />);
    expect(screen.queryByRole('button', { name: 'Usage details' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'All AI usage' }));
    expect(await screen.findByRole('dialog', { name: 'Claude usage' })).toBeTruthy();
  });
});

describe('Check security', () => {
  it('asks the AI to check the space and opens the conversation', async () => {
    usePrefs.setState({ mode: 'vibe' });
    try {
      useUi.setState({ spaceOverview: { yearly: true } });
      render(<App />);
      const overview = await screen.findByRole('region', { name: 'Overview' });
      await userEvent.click(within(overview).getByRole('button', { name: 'Check security' }));
      const tabs = screen.getByRole('tablist', { name: 'Space view' });
      expect(within(tabs).getByRole('tab', { name: 'AI' }).getAttribute('aria-selected')).toBe('true');
      expect(await screen.findByText(SECURITY_CHECK_REQUEST)).toBeTruthy();
    } finally {
      usePrefs.setState({ mode: 'developer' });
    }
  });
});

describe('a Vibe coder’s AI view', () => {
  it('keeps to Overview and AI, with no note that the project’s editor is off', () => {
    usePrefs.setState({ mode: 'vibe' });
    try {
      setMode('ai');
      render(<App />);
      const tabs = screen.getByRole('tablist', { name: 'Space view' });
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map((t) => t.textContent),
      ).toEqual(['Overview', 'AI']);
      expect(screen.queryByText('Editor off for this project')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open editor' })).toBeNull();
    } finally {
      usePrefs.setState({ mode: 'developer' });
    }
  });
});

describe('New space on sample data', () => {
  it('says branches need the engine instead of reading them forever', async () => {
    expect(window.strukt).toBeUndefined();
    render(<App />);
    act(() => useUi.getState().openDialog({ kind: 'newSpace' }));
    const dialog = await screen.findByRole('dialog', { name: 'New space' });
    await userEvent.click(within(dialog).getByRole('radio', { name: /Existing branch or PR/ }));
    expect(within(dialog).getByText('Branches show once Strukt is connected to its engine.')).toBeTruthy();
    expect(within(dialog).queryByText('Reading branches…')).toBeNull();
    act(() => useUi.getState().openDialog(null));
  });

  it('asks where it opens, except for a Vibe coder, who has no editor', async () => {
    render(<App />);
    act(() => useUi.getState().openDialog({ kind: 'newSpace' }));
    const dialog = await screen.findByRole('dialog', { name: 'New space' });
    expect(within(dialog).getByText('Opens in')).toBeTruthy();
    act(() => usePrefs.setState({ mode: 'vibe' }));
    try {
      expect(within(dialog).queryByText('Opens in')).toBeNull();
      expect(within(dialog).queryByRole('radio', { name: /Editor/ })).toBeNull();
    } finally {
      act(() => usePrefs.setState({ mode: 'developer' }));
      act(() => useUi.getState().openDialog(null));
    }
  });
});

describe('Link a ticket', () => {
  it('waits for a key when none is linked, and offers Unlink only for a linked one', async () => {
    useUi.setState({ route: { space: 'governor' } });
    const { unmount } = render(<App />);
    act(() => useUi.getState().setSpaceAsk({ spaceId: 'governor', kind: 'ticket' }));
    const none = await screen.findByRole('dialog', { name: 'Link a ticket' });
    expect(within(none).queryByRole('button', { name: 'Unlink' })).toBeNull();
    expect(within(none).getByRole('button', { name: 'Link ticket' }).hasAttribute('disabled')).toBe(true);
    act(() => useUi.getState().setSpaceAsk(null));
    unmount();

    useUi.setState({ route: { space: 'yearly' } });
    render(<App />);
    act(() => useUi.getState().setSpaceAsk({ spaceId: 'yearly', kind: 'ticket' }));
    const linked = await screen.findByRole('dialog', { name: 'Link a ticket' });
    await userEvent.clear(within(linked).getByRole('textbox', { name: 'Ticket' }));
    expect(within(linked).getByRole('button', { name: 'Unlink' })).toBeTruthy();
    act(() => useUi.getState().setSpaceAsk(null));
  });
});

describe('the Overview in every held state', () => {
  it('names the state in the bar and Where it stands, with no gaps in the words', () => {
    const before = useTravel.getState().status;
    const holds = [
      ['Offline', { reason: 'offline' }],
      [
        'Paused for usage',
        {
          reason: 'usage_limit',
          provider: 'claude',
          limit: '5-hour',
          until: Date.now() + 3_600_000,
          resetsAt: Date.now() + 3_600_000,
          unlimited: false,
        },
      ],
    ] as const;
    try {
      for (const [word, hold] of holds) {
        useTravel.setState({ status: { ...before, held: [{ spaceId: 'yearly', hold }] } });
        useUi.setState({ route: { space: 'yearly' }, spaceOverview: { yearly: true } });
        const { unmount } = render(<App />);
        expect(screen.getByTestId('topbar').textContent).toContain(word);
        const stands = screen.getByRole('region', { name: 'Where it stands' }).textContent ?? '';
        expect(stands).toContain(`Now${word}`);
        expect(document.body.textContent).not.toMatch(/undefined|NaN|\[object Object\]/);
        unmount();
      }
      useTravel.setState({ status: before });
      act(() => useSignIns.getState().set('yearly', true));
      render(<App />);
      expect(screen.getByTestId('topbar').textContent).toContain('Sign-in failed');
      expect(screen.getByRole('region', { name: 'Where it stands' }).textContent).toMatch(
        /NowSign-in failed.*Waits onYou/,
      );
    } finally {
      useTravel.setState({ status: before });
      useSignIns.getState().set('yearly', false);
    }
  });
});

describe('Open a draft PR on sample data', () => {
  it('says it needs the app instead of drafting forever, in whole sentences', async () => {
    render(<App />);
    act(() => useUi.getState().openDialog({ kind: 'openPr', spaceId: 'yearly' }));
    const dialog = await screen.findByRole('dialog', { name: 'Open a draft PR' });
    expect(within(dialog).getByText('Open this space in the Strukt app to do that.')).toBeTruthy();
    expect(dialog.textContent).not.toContain('Drafting the description');
    expect(dialog.textContent).not.toContain('your the');
    expect(dialog.textContent).not.toContain('No checks set up for this project');
    expect(dialog.textContent).toContain('Opened as a draft from your code host account');
    act(() => useUi.getState().openDialog(null));
  });
});

describe('Take over', () => {
  const base = {
    terminals: true,
    capable: true,
    takenOver: false,
    idle: true,
    canAsk: true,
    vibe: false,
    signInFailed: false,
  };
  it('shows only while the session is idle and the space has terminals', () => {
    expect(takeOverShown(base)).toBe(true);
    expect(takeOverShown({ ...base, idle: false })).toBe(false);
    expect(takeOverShown({ ...base, terminals: false })).toBe(false);
  });
  it('hides for a Vibe coder and after a sign-in failed', () => {
    expect(takeOverShown({ ...base, vibe: true })).toBe(false);
    expect(takeOverShown({ ...base, signInFailed: true })).toBe(false);
  });
});

describe('Mark ready', () => {
  it('says why beside it and is not the primary while something is open', () => {
    render(
      <TooltipProvider>
        <MarkReady unmet={['CI is still running', 'No AI review of the latest changes']} onClick={() => {}} />
      </TooltipProvider>,
    );
    const b = screen.getByRole('button', { name: 'Mark ready…' });
    expect(document.getElementById(b.getAttribute('aria-describedby')!)?.textContent).toBe(
      'CI is still running',
    );
    expect(b.className).not.toMatch(/primary/);
  });
  it('becomes the primary once nothing stands in the way, and still asks first', async () => {
    const onClick = vi.fn();
    render(
      <TooltipProvider>
        <MarkReady unmet={[]} onClick={onClick} />
      </TooltipProvider>,
    );
    const b = screen.getByRole('button', { name: 'Mark ready…' });
    expect(b.className).toMatch(/primary/);
    await userEvent.click(b);
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe('the Overview for a held space', () => {
  it('says why it waits, with no Resume now for a memory pause', async () => {
    const before = useTravel.getState().status;
    useTravel.setState({
      status: { ...before, held: [{ spaceId: 'yearly', hold: { reason: 'memory', level: 'critical' } }] },
    });
    useUi.setState({ spaceOverview: { yearly: true } });
    render(<App />);
    const overview = await screen.findByRole('region', { name: 'Overview' });
    expect(within(overview).getByText(/Memory on this Mac is critical/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Resume now/ })).toBeNull();
    expect(screen.getByTestId('topbar').textContent).toContain('Paused for memory');
    useTravel.setState({ status: before });
  });
});

describe('a Vibe coder’s running app', () => {
  it('says where it runs, and Stop the app asks first', async () => {
    render(
      <TooltipProvider>
        <VibeAppRunning spaceId="yearly" port={4310} />
      </TooltipProvider>,
    );
    expect(screen.getByText(/Your app is running at/).textContent).toContain('localhost:4310');
    await userEvent.click(screen.getByRole('button', { name: 'Stop the app…' }));
    const d = await screen.findByRole('dialog', { name: 'Stop the app?' });
    expect(within(d).getByText(/Your changes stay/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });
});
