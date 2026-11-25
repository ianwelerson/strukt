/**
 * D18.9: Home › Dashboards against a scripted bridge. App dashboards read the app's servers and
 * each project's own; the server picker groups them by project and offers only read-only
 * tools; a new source carries its project; the Home tab lists every project's dashboards and
 * renders no `undefined`.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parseDashboardSpec, type DashboardSpec } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '../src/data/workspace';
import { HomeView } from '../src/home/Home';
import {
  groupServers,
  parseServerKey,
  serverKey,
  serverLabel,
  withServer,
} from '../src/project/dashboards/servers';
import { copyTargets } from '../src/project/dashboards/editing';
import { useDashboardFiles } from '../src/project/dashboards/useDashboardFiles';
import type { DashboardServer } from '../src/project/dashboards/types';
import { useUi } from '../src/store';

const prod = (): DashboardSpec =>
  parseDashboardSpec({
    version: 1,
    id: 'prod',
    title: 'Production, all projects',
    sources: {
      web: {
        project: 'p_web',
        server: 'deploys-web',
        tool: 'list_deployments',
        read: { from: 'structured' },
      },
      tickets: { server: 'tickets', tool: 'search', read: { from: 'structured' } },
    },
    widgets: [
      {
        id: 'web',
        type: 'stat',
        x: 0,
        y: 0,
        w: 4,
        h: 1,
        data: { source: 'web', reduce: 'count' },
        props: { label: 'web deploys' },
      },
      {
        id: 'tickets',
        type: 'stat',
        x: 4,
        y: 0,
        w: 4,
        h: 1,
        data: { source: 'tickets', reduce: 'count' },
        props: { label: 'Tickets' },
      },
    ],
  });

const server = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  displayName: name,
  enabled: true,
  confirmedAt: 1,
  off: false,
  repoState: 'ok',
  ...extra,
});

let appFiles: { id: string; path: string; title: string; spec: DashboardSpec | null }[];
let write: ReturnType<typeof vi.fn>;
const original = window.strukt;

function bridge() {
  const query = vi.fn(async (path: string, input: { projectId?: string | null; id?: string }) => {
    if (path === 'dashboardChat.timeline') return null;
    if (path === 'dashboards.files.list') {
      if (input.projectId === null) return appFiles.map((f) => ({ ...f }));
      if (input.projectId === 'p_web')
        return [{ id: 'deploys', path: 'dashboards/deploys.json', title: 'Deploys', spec: prod() }];
      return [];
    }
    if (path === 'mcp.list')
      return [
        server('tickets', 'Tickets', { scope: 'app' }),
        server('deploys-web', 'Deploys', { scope: 'project' }),
        server('off-app', 'Not confirmed', { scope: 'app', confirmedAt: 0 }),
      ];
    if (path === 'mcp.forProject') {
      if (input.projectId === 'p_web')
        return {
          servers: [
            server('tickets', 'Tickets', { from: 'app' }),
            server('deploys-web', 'Deploys', { from: 'repo' }),
            server('stale', 'Changed in the repo', { from: 'repo', repoState: 'changed' }),
          ],
          pending: [],
        };
      return { servers: [server('deploys-api', 'Deploys', { from: 'project' })], pending: [] };
    }
    if (path === 'mcp.tools')
      return [
        { name: 'list_deployments', description: 'Lists them.', annotations: { readOnlyHint: true } },
        { name: 'redeploy', description: 'Deploys again.' },
        {
          name: 'purge',
          description: 'Purges.',
          annotations: { readOnlyHint: true, destructiveHint: true },
        },
      ];
    if (path === 'dashboards.get') return { results: {}, sources: [], offline: false, updatedAt: null };
    throw new Error(`unexpected ${path}`);
  });
  write = vi.fn(async (path: string, input: { spec?: DashboardSpec }) => {
    if (path === 'dashboards.files.save') {
      const parsed = parseDashboardSpec(input.spec);
      appFiles = [
        ...appFiles.filter((f) => f.id !== parsed.id),
        { id: parsed.id, path: `dashboards/${parsed.id}.json`, title: parsed.title, spec: parsed },
      ];
      return parsed;
    }
    if (path === 'home.dashboard' || path === 'dashboardChat.start') return {};
    if (path === 'dashboards.files.copy')
      return { dashboardId: 'prod', title: 'Production, all projects', path: '.strukt/dashboards/prod.json' };
    throw new Error(`unexpected ${path}`);
  });
  window.strukt = { ...original!, query: query as never, write: write as never };
}

beforeEach(() => {
  appFiles = [{ id: 'prod', path: 'dashboards/prod.json', title: 'Production, all projects', spec: prod() }];
  useDashboardFiles.setState({ scope: null, files: null, error: null, opening: null });
  useWorkspace.setState({
    projects: [
      { id: 'p_web', name: 'web', sub: 'repo', letter: 'W', color: '#000' },
      { id: 'p_api', name: 'api', sub: 'repo', letter: 'A', color: '#000' },
    ],
  });
  useUi.setState({ leaveGuard: null, route: { view: 'home' }, homeTab: 'dashboards' });
  bridge();
});
afterEach(() => {
  window.strukt = original;
});

describe('the server picker for app dashboards', () => {
  const servers: DashboardServer[] = [
    { id: 'deploys-web', displayName: 'Deploys', usable: true, project: 'p_web', projectName: 'web' },
    { id: 'tickets', displayName: 'Tickets', usable: true },
    { id: 'deploys-api', displayName: 'Deploys', usable: true, project: 'p_api', projectName: 'api' },
    { id: 'stale', displayName: 'Stale', usable: false, project: 'p_web', projectName: 'web' },
  ];

  it('puts app-wide servers first, then each project by name, usable ones only', () => {
    expect(groupServers(servers).map((g) => [g.label, g.servers.map((s) => s.id)])).toEqual([
      ['App-wide', ['tickets']],
      ['api', ['deploys-api']],
      ['web', ['deploys-web']],
    ]);
    // The server a source already names still shows.
    expect(groupServers(servers, { server: 'stale', project: 'p_web' })[2]!.servers.map((s) => s.id)).toEqual(
      ['deploys-web', 'stale'],
    );
    // A project's dashboard: one plain group.
    expect(groupServers([{ id: 'a', displayName: 'A', usable: true }])).toEqual([
      { label: null, servers: [{ id: 'a', displayName: 'A', usable: true }] },
    ]);
  });

  it('sets the source’s project for a project server and drops it for an app-wide one', () => {
    const source = { server: 'x', tool: 't', project: 'p_old' };
    expect(withServer(source, { server: 'deploys-api', project: 'p_api' })).toEqual({
      server: 'deploys-api',
      tool: 't',
      project: 'p_api',
    });
    expect(withServer(source, { server: 'tickets' })).toEqual({ server: 'tickets', tool: 't' });
    expect(parseServerKey(serverKey({ server: 'deploys-api', project: 'p_api' }))).toEqual({
      server: 'deploys-api',
      project: 'p_api',
    });
    expect(parseServerKey(serverKey({ server: 'tickets' }))).toEqual({ server: 'tickets' });
    expect(serverLabel(servers, { server: 'deploys-api', project: 'p_api' })).toBe('Deploys in api');
    expect(serverLabel(servers, { server: 'tickets' })).toBe('Tickets, app-wide');
  });
});

describe('Home › Dashboards', () => {
  it('shows the app dashboards, their sources and every project’s dashboards, with no undefined', async () => {
    render(<HomeView />);
    expect(await screen.findByRole('heading', { name: 'Production, all projects' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Dashboards' })).toBeTruthy();
    expect(screen.getByText('On this Mac')).toBeTruthy();
    expect(screen.getByText('Servers in 1 project and 1 app-wide')).toBeTruthy();
    const sources = screen.getByRole('group', { name: 'Sources' });
    await waitFor(() => expect(within(sources).getByText('in web')).toBeTruthy());
    expect(within(sources).getByText('app-wide')).toBeTruthy();
    expect(await screen.findByText('In projects')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Deploys\s*web/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Saved in the repo' })).toBeNull();
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);

    // Opening a project's dashboard goes to that project's page, on that dashboard.
    await userEvent.click(screen.getByRole('button', { name: /Deploys\s*web/ }));
    expect(useUi.getState().route).toEqual({ project: 'p_web', tab: 'dashboards' });
    expect(useDashboardFiles.getState().opening).toEqual({ scope: 'p_web', id: 'deploys' });
  });

  it('copies an app dashboard only into the project its sources name', async () => {
    expect(copyTargets(prod(), useWorkspace.getState().projects)).toEqual(['p_web']);
    const appWide = { ...prod(), sources: { tickets: prod().sources.tickets! } };
    expect(copyTargets(appWide, useWorkspace.getState().projects)).toEqual(['p_web', 'p_api']);
    const two = {
      ...prod(),
      sources: { ...prod().sources, api: { ...prod().sources.web!, project: 'p_api' } },
    };
    expect(copyTargets(two, useWorkspace.getState().projects)).toEqual([]);

    render(<HomeView />);
    await screen.findByRole('heading', { name: 'Production, all projects' });
    await userEvent.click(screen.getByRole('button', { name: 'More for this dashboard' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Copy to a project' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy to' }));
    expect((await screen.findAllByRole('menuitemradio')).map((o) => o.textContent)).toEqual(['web']);
    await userEvent.keyboard('{Escape}');
    expect(within(dialog).getByText(/its page there offers to add it to the config space/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy to the project' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('dashboards.files.copy', {
        from: null,
        to: 'p_web',
        dashboardId: 'prod',
      }),
    );
    expect(await screen.findByText(/Copied Production, all projects to web/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });

  it('adds a widget from a project’s server: grouped picker, read-only tools only, project on the source', async () => {
    render(<HomeView />);
    await screen.findByRole('heading', { name: 'Production, all projects' });
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await userEvent.click(await screen.findByRole('button', { name: /Add widget/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /^Table/ }));
    await userEvent.click(within(dialog).getByLabelText('A new source'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Server' }));
    const menu = await screen.findByRole('menu');
    expect(menu.textContent).toBe('App-wideTicketsapiDeploys (api)webDeploys (web)');
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Deploys (api)' }));
    const tools = await within(dialog).findByRole('radiogroup');
    expect(
      within(tools)
        .getAllByRole('radio')
        .map((r) => (r as HTMLInputElement).value),
    ).toEqual(['list_deployments']);
    await userEvent.click(within(tools).getByLabelText(/list_deployments/));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    await userEvent.type(within(dialog).getByLabelText('Widget title'), 'api deploys');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add widget' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(write).toHaveBeenCalledWith('dashboards.files.save', expect.anything()));
    const [, input] = write.mock.calls.find(([p]) => p === 'dashboards.files.save')!;
    expect(input.projectId).toBeNull();
    const added = Object.values((input.spec as DashboardSpec).sources).find(
      (s) => s.server === 'deploys-api',
    );
    expect(added).toMatchObject({ project: 'p_api', tool: 'list_deployments' });
    expect(await screen.findByText('Saved Production, all projects on this Mac')).toBeTruthy();
  });

  it('starts an empty Home with New dashboard, which opens the builder in place, and Blank dashboard', async () => {
    appFiles = [];
    render(<HomeView />);
    expect(await screen.findByText('No dashboards yet')).toBeTruthy();
    const empty = screen.getByText('No dashboards yet').parentElement!;
    expect(within(empty).getByRole('button', { name: 'Blank dashboard' })).toBeTruthy();
    await userEvent.click(within(empty).getByRole('button', { name: 'New dashboard' }));
    // The builder opens in Home's Dashboards: Home's chat isn't touched.
    expect(await screen.findByRole('complementary', { name: 'Dashboard builder' })).toBeTruthy();
    expect(useUi.getState().homeTab).toBe('dashboards');
    await waitFor(() => expect(write).toHaveBeenCalledWith('dashboardChat.start', {}));
    expect(write).not.toHaveBeenCalledWith('home.dashboard', expect.anything());
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });
});
