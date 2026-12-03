import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES, SERVICE_STATUS_LABELS } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { ModelPicker } from '../src/ai/ModelPicker';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { DefaultAgentSuggestion } from '../src/work/DefaultAgentSuggestion';
import { ExperimentalIntegrations, SAMPLE_EXPERIMENTAL } from '../src/work/ExperimentalIntegrations';
import { useMcp } from '../src/work/useMcp';
import { useWork } from '../src/work/useWork';

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'connections',
    sidebar: { space: 'rail', work: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useWork.setState({ board: null, integrations: null, error: null, toast: null });
  useMcp.setState({
    servers: null,
    recommendations: [],
    results: null,
    query: '',
    searching: false,
    error: null,
  });
});
afterEach(() => {
  delete (window as { strukt?: unknown }).strukt;
  useWorkspace.setState({ source: 'sample' });
});

describe('Settings › Connections › Experimental integrations', () => {
  it('sits at the bottom, closed, and counts nowhere until you open it', async () => {
    render(<App />);
    const builtIn = await screen.findByRole('region', { name: 'Built in' });
    const section = screen.getByRole('region', { name: 'Experimental integrations' });
    // After every other section.
    expect(builtIn.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const head = within(section).getByRole('button', { name: /Experimental integrations/ });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(within(section).queryByRole('region', { name: 'Sample agent' })).toBeNull();
    // The built-in list never shows them.
    expect(within(builtIn).queryByText('Sample agent')).toBeNull();
    expect(within(builtIn).queryByText(SERVICE_STATUS_LABELS.experimental)).toBeNull();
  });

  it('shows each card as Experimental, never Ready, with what it can’t do and no undefined', async () => {
    render(<App />);
    const section = await screen.findByRole('region', { name: 'Experimental integrations' });
    await userEvent.click(within(section).getByRole('button', { name: /Experimental integrations/ }));
    const card = await within(section).findByRole('region', { name: 'Sample agent' });
    expect(within(card).getByText('Experimental')).toBeTruthy();
    expect(within(section).queryByText(SERVICE_STATUS_LABELS.tested)).toBeNull();
    expect(within(card).getByText('No sandbox: can’t run in spaces')).toBeTruthy();
    expect(within(card).getByText('Usage is estimated')).toBeTruthy();
    expect(within(card).getByText('Home and read-only reviews')).toBeTruthy();
    const cli = within(section).getByRole('region', { name: 'Sample CLI agent' });
    expect(within(cli).getByText('Doesn’t ask before every command')).toBeTruthy();
    expect(within(cli).getByText('Nowhere yet')).toBeTruthy();
    expect(within(section).getByRole('switch', { name: 'Allow experimental integrations' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined|null|NaN|;/);
  });

  it('asks first, naming what isn’t checked, before turning one on', async () => {
    render(<App />);
    const section = await screen.findByRole('region', { name: 'Experimental integrations' });
    await userEvent.click(within(section).getByRole('button', { name: /Experimental integrations/ }));
    const card = await within(section).findByRole('region', { name: 'Sample agent' });
    // While the master switch is off, no card can be turned on.
    const turnOn = within(card).getByRole('button', { name: 'Turn on' }) as HTMLButtonElement;
    expect(turnOn.disabled).toBe(true);
    expect(within(card).getByText('Allow experimental integrations first')).toBeTruthy();
    await userEvent.click(within(section).getByRole('switch', { name: 'Allow experimental integrations' }));
    await waitFor(() => expect(turnOn.disabled).toBe(false));
    expect(within(card).queryByText('Allow experimental integrations first')).toBeNull();
    await userEvent.click(turnOn);
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Sample agent?' });
    expect(
      within(dialog).getByText('Sample agent is experimental. Strukt doesn’t check it on release.'),
    ).toBeTruthy();
    expect(within(dialog).getByText('Not checked')).toBeTruthy();
    for (const gap of SAMPLE_EXPERIMENTAL.integrations[0]!.gaps)
      expect(within(dialog).getByText(gap)).toBeTruthy();
    expect(within(dialog).getByText(/Runs in: Home and read-only reviews/)).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/undefined/);
    // Keep it off: nothing changes.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep it off' }));
    expect(within(card).getByText('Off')).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Turn on' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Turn on Sample agent' }));
    await waitFor(() => expect(within(card).getByText('On')).toBeTruthy());
    expect(
      within(section)
        .getByRole('switch', { name: 'Allow experimental integrations' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('switches through the engine, with confirmed only after the confirm', async () => {
    const state = {
      enabled: true,
      integrations: [{ ...SAMPLE_EXPERIMENTAL.integrations[0]! }],
    };
    const query = vi.fn().mockResolvedValue(state);
    const write = vi
      .fn()
      .mockResolvedValue({ enabled: true, integrations: [{ ...state.integrations[0]!, on: true }] });
    (window as unknown as { strukt: unknown }).strukt = { query, write };
    useWorkspace.setState({ source: 'engine' });
    render(<ExperimentalIntegrations />);
    await userEvent.click(screen.getByRole('button', { name: /Experimental integrations/ }));
    await waitFor(() => expect(query).toHaveBeenCalledWith('integrations.experimental'));
    await userEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    expect(write).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Turn on Sample agent' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.setExperimental', {
        providerId: 'sample-agent',
        on: true,
        confirmed: true,
      }),
    );
    expect(await screen.findByText('On')).toBeTruthy();
  });

  it('connects a code host that is on with its address and a token, through the engine', async () => {
    const gitlab = SAMPLE_EXPERIMENTAL.integrations.find((i) => i.id === 'gitlab')!;
    let connected = false;
    const query = vi.fn(async () => ({
      enabled: true,
      integrations: [
        {
          ...gitlab,
          on: true,
          connection: connected
            ? { state: 'connected', account: 'sam', error: null }
            : { state: 'not_connected', account: null, error: null },
          address: {
            setting: 'gitlab.url',
            value: connected ? 'https://code.example.com' : 'https://gitlab.com',
          },
        },
      ],
    }));
    const write = vi.fn(async (path: string) => {
      if (path === 'integrations.connect') connected = true;
      return {};
    });
    (window as unknown as { strukt: unknown }).strukt = { query, write };
    useWorkspace.setState({ source: 'engine' });
    render(<ExperimentalIntegrations />);
    await userEvent.click(screen.getByRole('button', { name: /Experimental integrations/ }));
    const card = await screen.findByRole('region', { name: 'GitLab' });
    expect(within(card).getByText('Not connected')).toBeTruthy();
    expect(within(card).getByText('Doesn’t create repos')).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Connect…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect GitLab' });
    const save = within(dialog).getByRole('button', { name: 'Save and connect' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const address = within(dialog).getByRole('textbox', { name: 'GitLab address' });
    await userEvent.clear(address);
    await userEvent.type(address, 'https://code.example.com');
    await userEvent.type(within(dialog).getByLabelText('GitLab token'), 'glpat-0123456789');
    await userEvent.click(save);
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.connect', {
        providerId: 'gitlab',
        method: 'api_key',
        secret: 'glpat-0123456789',
      }),
    );
    // The address is saved first, so the token goes only there.
    expect(write.mock.calls[0]).toEqual([
      'settings.set',
      { key: 'gitlab.url', value: 'https://code.example.com', scope: { scope: 'global' } },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Connect GitLab' })).toBeNull());
    expect(await within(card).findByText('Connected as sam')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Disconnect' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined|NaN|;/);
  });

  it('saves a built-in agent’s key to the Keychain once it is on (Codex, D25.6)', async () => {
    const codex = {
      id: 'codex',
      kind: 'agent',
      displayName: 'Codex',
      description: 'OpenAI’s coding agent, through its app-server',
      on: true,
      gaps: ['May run commands itself, not through Strukt', 'Usage is estimated'],
      places: { space: true, home: true, review: true },
      runsIn: 'Spaces, Home and reviews',
      local: null,
      takesKey: true,
    };
    const query = vi.fn().mockResolvedValue({ enabled: true, integrations: [codex] });
    const write = vi.fn().mockResolvedValue({});
    (window as unknown as { strukt: unknown }).strukt = { query, write };
    useWorkspace.setState({ source: 'engine' });
    render(<ExperimentalIntegrations />);
    await userEvent.click(screen.getByRole('button', { name: /Experimental integrations/ }));
    const card = await screen.findByRole('region', { name: 'Codex' });
    expect(within(card).getByText('Spaces, Home and reviews')).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Save key…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save a key for Codex' });
    const save = within(dialog).getByRole('button', { name: 'Save key' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('API key'), 'sk-test-0123456789');
    await userEvent.click(save);
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.connect', {
        providerId: 'codex',
        method: 'api_key',
        secret: 'sk-test-0123456789',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save a key for Codex' })).toBeNull());
    expect(document.body.textContent).not.toMatch(/undefined|null|NaN|;/);
  });

  it('offers no key while the agent is off', async () => {
    const codex = {
      ...SAMPLE_EXPERIMENTAL.integrations[0]!,
      id: 'codex',
      displayName: 'Codex',
      takesKey: true,
    };
    (window as unknown as { strukt: unknown }).strukt = {
      query: vi.fn().mockResolvedValue({ enabled: true, integrations: [codex] }),
      write: vi.fn(),
    };
    useWorkspace.setState({ source: 'engine' });
    render(<ExperimentalIntegrations />);
    await userEvent.click(screen.getByRole('button', { name: /Experimental integrations/ }));
    const card = await screen.findByRole('region', { name: 'Codex' });
    expect(within(card).queryByRole('button', { name: 'Save key…' })).toBeNull();
  });

  it('says None yet when the engine has none', async () => {
    (window as unknown as { strukt: unknown }).strukt = {
      query: vi.fn().mockResolvedValue({ enabled: false, integrations: [] }),
      write: vi.fn(),
    };
    useWorkspace.setState({ source: 'engine' });
    render(<ExperimentalIntegrations />);
    await userEvent.click(screen.getByRole('button', { name: /Experimental integrations/ }));
    expect(await screen.findByText('None yet.')).toBeTruthy();
  });
});

describe('the default agent follows your setup (ADR 0034, amended)', () => {
  const engine = (provider = 'claude') => {
    const on = {
      enabled: true,
      integrations: SAMPLE_EXPERIMENTAL.integrations.map((i) => ({ ...i, on: true })),
    };
    const query = vi.fn(async (path: string) =>
      path === 'integrations.experimental' ? on : { 'ai.provider': provider },
    );
    const write = vi.fn().mockResolvedValue({});
    (window as unknown as { strukt: unknown }).strukt = { query, write };
    useWorkspace.setState({ source: 'engine' });
    return { query, write };
  };

  it('with no Claude, suggests the agent that fits best, asks, and keeps your answer', async () => {
    const { write } = engine();
    render(<DefaultAgentSuggestion claudeConnected={false} />);
    const card = await screen.findByRole('region', { name: 'Default agent' });
    // Sample agent runs in Home and reviews, the CLI one nowhere: it fits best.
    expect(within(card).getByText('Use Sample agent as your default agent?')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Set up Claude' })).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole('button', { name: 'Use Sample agent' }));
    expect(write).toHaveBeenCalledWith('settings.set', { key: 'ai.provider', value: 'sample-agent' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Default agent' })).toBeNull());
    expect(document.body.textContent).not.toMatch(/undefined|;/);
  });

  it('says nothing while Claude is connected, or once you chose an agent', async () => {
    const { query } = engine();
    const { unmount } = render(<DefaultAgentSuggestion claudeConnected />);
    expect(screen.queryByRole('region', { name: 'Default agent' })).toBeNull();
    expect(query).not.toHaveBeenCalled();
    unmount();
    const chosen = engine('sample-agent');
    render(<DefaultAgentSuggestion claudeConnected={false} />);
    await waitFor(() => expect(chosen.query).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('region', { name: 'Default agent' })).toBeNull();
  });
});

describe('the provider picker', () => {
  it('shows an experimental agent that can’t run here, disabled, with the reason', async () => {
    const onProvider = vi.fn();
    render(
      <ModelPicker
        providers={[
          { id: 'claude', label: 'Claude' },
          {
            id: 'sample-agent',
            label: 'Sample agent (experimental)',
            unavailable: "It has no sandbox, so it can't run in spaces.",
          },
        ]}
        provider="claude"
        models={[{ id: 'm', label: 'Opus 5.5', efforts: [] }]}
        model="m"
        effort={null}
        effortSupported={false}
        onProvider={onProvider}
        onModel={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Provider, model and effort' }));
    const item = await screen.findByRole('menuitemradio', { name: /Sample agent \(experimental\)/ });
    expect(item.textContent).toContain("It has no sandbox, so it can't run in spaces.");
    expect(item.getAttribute('aria-disabled') ?? item.getAttribute('data-disabled')).not.toBeNull();
    await userEvent.click(item).catch(() => {});
    expect(onProvider).not.toHaveBeenCalled();
  });

  it('lists what an experimental agent that can run here can’t do yet (D23.6)', async () => {
    const onProvider = vi.fn();
    render(
      <ModelPicker
        providers={[
          { id: 'claude', label: 'Claude' },
          {
            id: 'sample-agent',
            label: 'Sample agent (experimental)',
            gaps: ['Usage is estimated', 'No skills'],
          },
        ]}
        provider="claude"
        models={[{ id: 'm', label: 'Opus 5.5', efforts: [] }]}
        model="m"
        effort={null}
        effortSupported={false}
        onProvider={onProvider}
        onModel={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Provider, model and effort' }));
    const item = await screen.findByRole('menuitemradio', { name: /Sample agent \(experimental\)/ });
    expect(item.textContent).toContain('Usage is estimated. No skills');
    expect(document.body.textContent).not.toContain('undefined');
    await userEvent.click(item);
    expect(onProvider).toHaveBeenCalledWith('sample-agent');
  });
});
