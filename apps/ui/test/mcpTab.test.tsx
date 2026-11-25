/**
 * The MCP tab (R3-8): in the sidebar next to Skills, with Discover, Recommended and Installed laid
 * out like Skills, Connect asking where first, suggestions dismissed per project with Undo and
 * Recommend again, and the same suggestion cards on a project's Connections tab.
 */
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useMcpTab } from '../src/mcp/McpView';
import { ProjectConnections } from '../src/project/Connections';
import { useUi } from '../src/store';
import { SAMPLE_RESULTS, SAMPLE_SERVERS, SAMPLE_SUGGESTIONS, useMcp } from '../src/work/useMcp';

const original = window.strukt;
/** No stray "undefined" anywhere, and no "·" separator in the tab's copy. */
const clean = () => {
  expect(document.body.textContent).not.toMatch(/undefined/);
  for (const s of document.querySelectorAll('section')) expect(s.textContent).not.toContain('·');
};

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'mcp' },
    sidebar: { space: 'rail', work: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useMcpTab.setState({ filter: 'discover', text: '', picked: true });
  useMcp.setState({
    servers: null,
    recommendations: [],
    suggestions: null,
    results: null,
    query: '',
    searching: false,
    error: null,
  });
});
afterEach(() => {
  window.strukt = original;
});

describe('MCP tab', () => {
  it('sits in the sidebar after Skills and opens on Discover with the installed column', async () => {
    useUi.setState({ route: { view: 'home' } });
    const user = userEvent.setup();
    render(<App />);
    const nav = screen.getByRole('button', { name: 'MCP' });
    const skills = screen.getByRole('button', { name: 'Skills' });
    expect(skills.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(nav);
    expect(await screen.findByRole('heading', { level: 1, name: 'MCP' })).toBeTruthy();
    const card = await screen.findByRole('region', { name: 'Resend' });
    expect(within(card).getByText('Official')).toBeTruthy();
    expect(within(card).getByText('https://mcp.resend.com/mcp')).toBeTruthy();
    // The installed column, like Skills': Global with its servers and their state.
    expect(screen.getByText('Better Stack')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Manage' })).toBeTruthy();
    clean();
  });

  it('Connect asks where first: each project, then Globally', async () => {
    const user = userEvent.setup();
    render(<App />);
    const card = await screen.findByRole('region', { name: 'Resend' });
    await user.click(within(card).getByRole('button', { name: 'Connect Resend' }));
    const items = await screen.findAllByRole('menuitem');
    const labels = items.map((x) => x.textContent ?? '');
    expect(labels.at(-1)).toContain('Globally');
    expect(labels[0]).toMatch(/ only/);
  });

  it('marks a server you have as connected, with Manage that opens Installed', async () => {
    useMcp.setState({
      results: [{ ...SAMPLE_RESULTS[0]!, name: 'app.linear/linear', title: 'Linear' }],
    });
    const user = userEvent.setup();
    render(<App />);
    const card = await screen.findByRole('region', { name: 'Linear' });
    expect(within(card).getByText('Connected globally')).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: 'Manage' }));
    const global = await screen.findByRole('region', { name: 'Global' });
    for (const s of SAMPLE_SERVERS)
      expect(within(global).getByRole('region', { name: s.displayName })).toBeTruthy();
    clean();
  });

  it('suggests per project, dismisses with Undo and brings one back with Recommend again', async () => {
    useMcpTab.setState({ filter: 'suggested' });
    const user = userEvent.setup();
    render(<App />);
    const card = await screen.findByRole('region', { name: 'Sentry' });
    expect(within(card).getByText('web uses Sentry')).toBeTruthy();
    expect(within(card).getByText('apps/web')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Stripe' })).toBeNull();
    clean();

    await user.click(within(card).getByRole('button', { name: 'More for Sentry' }));
    await user.click(await screen.findByRole('menuitem', { name: /Not for web/ }));
    expect(await screen.findByText(/Sentry won’t be recommended in web/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Sentry' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('region', { name: 'Sentry' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '1 dismissed' }));
    const list = screen.getByRole('region', { name: 'Dismissed recommendations' });
    expect(within(list).getByText('strukt uses Stripe')).toBeTruthy();
    await user.click(within(list).getByRole('button', { name: 'Recommend again' }));
    expect(await screen.findByRole('region', { name: 'Stripe' })).toBeTruthy();
    expect(useMcp.getState().suggestions!.every((x) => !x.hidden)).toBe(true);
  });

  it('a dismiss reaches the engine as mcp.dismiss for that project', async () => {
    const write = vi.fn(async () => ({}));
    window.strukt = {
      ...original!,
      query: vi.fn(async () => []) as never,
      write: write as never,
    };
    useWorkspace.setState({ source: 'engine' });
    useMcp.setState({ suggestions: SAMPLE_SUGGESTIONS.map((x) => ({ ...x })) });
    await useMcp.getState().hideSuggestion({ key: 'project:web:sentry' }, true);
    expect(write).toHaveBeenCalledWith('mcp.dismiss', { key: 'project:web:sentry', dismissed: true });
    await useMcp.getState().hideSuggestion({ key: 'project:web:sentry' }, false);
    expect(write).toHaveBeenLastCalledWith('mcp.dismiss', { key: 'project:web:sentry', dismissed: false });
    useWorkspace.setState({ source: 'sample' });
  });
});

describe("A project's Connections tab uses the same suggestions", () => {
  it('Not for web with Undo, and Recommend again from the dismissed list', async () => {
    useWorkspace.setState({
      projects: [{ id: 'p_web', name: 'web', appPath: 'apps/web', repoPath: '/r/harbor' }] as never,
    });
    const recs = [
      {
        key: 'project:p_web:sentry',
        repo: 'web',
        project: 'web',
        projectId: 'p_web',
        service: 'Sentry',
        category: 'observability',
        search: 'sentry',
        title: 'web uses Sentry',
        detail: 'Found `@sentry/nextjs` in apps/web.',
        from: 'apps/web',
        domain: 'sentry.io',
        official: null,
        hidden: false,
      },
      {
        key: 'project:p_web:resend',
        repo: 'web',
        project: 'web',
        projectId: 'p_web',
        service: 'Resend',
        category: 'email',
        search: 'resend',
        title: 'web uses Resend',
        detail: 'Found `RESEND_API_KEY` in .env.example.',
        from: '.env.example',
        domain: 'resend.com',
        official: null,
        hidden: true,
      },
    ];
    const write = vi.fn(async (_path: string, input: { key: string; dismissed: boolean }) => {
      const r = recs.find((x) => x.key === input.key);
      if (r) r.hidden = input.dismissed;
      return {};
    });
    const query = vi.fn(async (path: string, input: unknown) => {
      if (path === 'mcp.projectRecommendations') {
        expect(input).toEqual({ projectId: 'p_web', includeHidden: true });
        return recs.map((x) => ({ ...x }));
      }
      return { servers: [], pending: [] };
    });
    window.strukt = { ...original!, query: query as never, write: write as never };
    const user = userEvent.setup();
    render(<ProjectConnections projectId="p_web" />);
    const section = await screen.findByRole('region', { name: 'Recommended for web' });
    const card = await within(section).findByRole('region', { name: 'Sentry' });
    expect(within(card).getByText('web uses Sentry')).toBeTruthy();
    expect(screen.queryByText('Not for me')).toBeNull();
    clean();

    await user.click(within(card).getByRole('button', { name: 'More for Sentry' }));
    await user.click(await screen.findByRole('menuitem', { name: /Not for web/ }));
    expect(write).toHaveBeenCalledWith('mcp.dismiss', { key: 'project:p_web:sentry', dismissed: true });
    expect(await screen.findByText(/Sentry won’t be recommended in web/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(write).toHaveBeenLastCalledWith('mcp.dismiss', {
        key: 'project:p_web:sentry',
        dismissed: false,
      }),
    );

    await user.click(await screen.findByRole('button', { name: '1 dismissed' }));
    await user.click(screen.getByRole('button', { name: 'Recommend again' }));
    await waitFor(() =>
      expect(write).toHaveBeenLastCalledWith('mcp.dismiss', {
        key: 'project:p_web:resend',
        dismissed: false,
      }),
    );
    expect(await within(section).findByRole('region', { name: 'Resend' })).toBeTruthy();
  });
});
