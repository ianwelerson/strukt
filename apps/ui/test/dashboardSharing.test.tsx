/**
 * Sharing dashboards (ADR 0032) against a scripted bridge. A structural change to a committed
 * project dashboard asks where it goes and lands in a space, a small edit saves as before, and
 * the bar offers Commit. Home's shared repo: Connect lists your repos and says what happens, a
 * change pops the confirm card before its draft PR, and a conflict offers Keep mine or Take
 * theirs. Nothing renders `undefined`.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parseDashboardSpec, type DashboardSpec } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDashboards } from '../src/project/dashboards/Dashboards';
import { useHomeRepo, type HomeRepo, type SpaceChange } from '../src/project/dashboards/Sharing';
import { useDashboardFiles } from '../src/project/dashboards/useDashboardFiles';
import { ProjectDashboards } from '../src/project/slots';
import { useUi } from '../src/store';

const base = (): DashboardSpec =>
  parseDashboardSpec({
    version: 1,
    id: 'deploys',
    title: 'Deploys',
    sources: {
      deploys: {
        server: 'deploy-host',
        tool: 'list_deployments',
        read: { from: 'structured', path: '$.items[*]' },
      },
    },
    widgets: [
      {
        id: 'total',
        type: 'stat',
        x: 0,
        y: 0,
        w: 3,
        h: 1,
        data: { source: 'deploys', reduce: 'count' },
        props: { label: 'Deploys, 14 days' },
      },
      {
        id: 'latest',
        type: 'list',
        x: 3,
        y: 0,
        w: 5,
        h: 2,
        data: { source: 'deploys' },
        props: { label: 'Latest deploys', title: 'name' },
      },
    ],
  });

const REPO: HomeRepo['repo'] = {
  provider: 'github',
  hostName: 'GitHub',
  owner: 'acme',
  name: 'dashboards',
  url: 'https://github.com/acme/dashboards',
  defaultBranch: 'main',
};

let files: { id: string; path: string; title: string; spec: DashboardSpec | null; committed?: boolean }[];
let changes: SpaceChange[];
let repo: HomeRepo;
let write: ReturnType<typeof vi.fn>;
const original = window.strukt;

function bridge() {
  const query = vi.fn(async (path: string) => {
    if (path === 'dashboards.files.list') return files.map((f) => ({ ...f }));
    if (path === 'dashboards.changes.list') return changes.map((c) => ({ ...c }));
    if (path === 'dashboards.repo.status') return structuredClone(repo);
    if (path === 'projects.hostRepos')
      return {
        host: 'github',
        hostName: 'GitHub',
        repos: [
          {
            owner: 'acme',
            name: 'dashboards',
            description: 'Team dashboards',
            private: true,
            archived: false,
          },
          { owner: 'acme', name: 'web', description: null, private: true, archived: false },
        ],
      };
    if (path === 'projects.repoOwners')
      return { host: 'github', hostName: 'GitHub', owners: [{ login: 'acme' }] };
    if (path === 'mcp.forProject') return { servers: [], pending: [] };
    if (path === 'mcp.list') return [];
    if (path === 'dashboards.get') return { results: {}, sources: [], offline: false, updatedAt: null };
    if (path === 'dashboardChat.timeline') return null;
    if (path === 'projects.dashboards') return [];
    if (path === 'configSpace.status')
      return {
        projectId: 'p1',
        available: true,
        space: null,
        waiting: [],
        toAdd: [],
        conflicts: [],
        candidates: [],
      };
    throw new Error(`unexpected ${path}`);
  });
  write = vi.fn(async (path: string, input: { spec?: DashboardSpec; dashboardId?: string }) => {
    if (path === 'dashboards.files.save') {
      const parsed = parseDashboardSpec(input.spec);
      files = files.map((f) => (f.id === parsed.id ? { ...f, title: parsed.title, spec: parsed } : f));
      if (repo.connected)
        repo.changes = [
          {
            dashboardId: parsed.id,
            title: parsed.title,
            kind: 'changed',
            state: 'local',
            branch: null,
            pr: null,
            error: null,
            updatedAt: 1,
          },
        ];
      return parsed;
    }
    if (path === 'dashboards.changes.save') {
      const parsed = parseDashboardSpec(input.spec);
      changes = [
        {
          dashboardId: parsed.id,
          title: parsed.title,
          spaceId: 'spc_1',
          spaceTitle: 'Project config',
          branch: 'strukt/config',
          state: 'uncommitted',
          pr: null,
          spec: parsed,
          what: ['removes 1 widget'],
        },
      ];
      return {
        to: 'space',
        spec: parsed,
        change: { kind: 'structural', what: ['removes 1 widget'] },
        space: {
          id: 'spc_1',
          title: 'Project config',
          branch: 'strukt/config',
          reused: false,
        },
      };
    }
    if (path === 'dashboards.changes.commit') {
      changes = changes.map((c) => ({ ...c, state: 'committed' as const }));
      return { sha: 'abc', spaceId: 'spc_1', branch: 'strukt/dashboard-deploys' };
    }
    if (path === 'dashboards.repo.share') {
      repo.changes = repo.changes.map((c) => ({
        ...c,
        state: 'in_review' as const,
        branch: 'strukt/dashboards/deploys',
        pr: { number: 4, url: 'https://github.com/acme/dashboards/pull/4' },
      }));
      return repo.changes[0];
    }
    if (path === 'dashboards.repo.connect') {
      repo = { ...repo, connected: true, repo: REPO, fetchedAt: Date.now(), headSha: 'a1' };
      return repo;
    }
    if (path === 'dashboards.repo.resolve') {
      repo.changes = [];
      return null;
    }
    if (path === 'dashboards.repo.fetch') return { moved: false, status: repo };
    throw new Error(`unexpected ${path}`);
  });
  window.strukt = { ...original!, query: query as never, write: write as never };
}

const calls = (path: string) =>
  write.mock.calls.filter(([p]) => p === path).map(([, i]) => i as Record<string, unknown>);
const noUndefined = () => expect(document.body.textContent).not.toMatch(/undefined|NaN/);

beforeEach(() => {
  files = [
    { id: 'deploys', path: 'dashboards/deploys.json', title: 'Deploys', spec: base(), committed: true },
  ];
  changes = [];
  repo = {
    connected: false,
    repo: null,
    path: null,
    headSha: null,
    fetchedAt: null,
    fetchError: null,
    changes: [],
  };
  useDashboardFiles.setState({ scope: null, files: null, error: null, opening: null });
  useHomeRepo.setState({ status: null, fetching: false, error: null });
  useUi.setState({ leaveGuard: null, route: { project: 'p1', tab: 'dashboards' }, dialog: null });
  bridge();
});
afterEach(() => {
  window.strukt = original;
});

describe('a project dashboard’s structural change', () => {
  it('asks first, then starts the config space with the change, and commits happen there', async () => {
    render(<ProjectDashboards projectId="p1" />);
    await screen.findByRole('heading', { name: 'Deploys' });
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await userEvent.click(screen.getByRole('radio', { name: 'View JSON' }));
    const box = screen.getByLabelText('.strukt/dashboards/deploys.json');
    const spec = JSON.parse((box as HTMLTextAreaElement).value) as DashboardSpec;
    fireEvent.change(box, { target: { value: JSON.stringify({ ...spec, widgets: [spec.widgets[0]] }) } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    const dialog = await screen.findByRole('dialog', {
      name: 'Start a config space with this change to Deploys?',
    });
    expect(within(dialog).getByRole('list', { name: 'What changed' }).textContent).toContain(
      'Removes 1 widget',
    );
    expect(within(dialog).getByText(/The main checkout stays as it is/)).toBeTruthy();
    noUndefined();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start a config space' }));

    await waitFor(() => expect(calls('dashboards.changes.save')).toHaveLength(1));
    expect(calls('dashboards.changes.save')[0]).toMatchObject({ projectId: 'p1', confirmed: true });
    expect(calls('dashboards.changes.save')[0]).not.toHaveProperty('spaceId');
    expect(calls('dashboards.files.save')).toHaveLength(0);
    expect(await screen.findByText('Put the change in Project config, not committed yet')).toBeTruthy();

    const bar = await screen.findByRole('status', { name: 'Change in a space' });
    expect(bar.textContent).toContain('Your change waits in Project config, not committed yet.');
    // No commit of one dashboard: the config space's changes are committed together, there.
    expect(within(bar).queryByRole('button', { name: 'Commit' })).toBeNull();
    await userEvent.click(within(bar).getByRole('button', { name: 'Open the space' }));
    expect(useUi.getState().route).toMatchObject({ space: 'spc_1' });
    noUndefined();
  });

  it('offers a draft PR once the config space committed the change', async () => {
    changes = [
      {
        dashboardId: 'deploys',
        title: 'Deploys',
        spaceId: 'spc_1',
        spaceTitle: 'Project config',
        branch: 'strukt/config',
        state: 'committed',
        pr: null,
        spec: base(),
        what: ['removes 1 widget'],
      },
    ];
    render(<ProjectDashboards projectId="p1" />);
    const committed = await screen.findByText(/committed on strukt\/config/);
    await userEvent.click(
      within(committed.closest('[role="status"]')!).getByRole('button', { name: 'Open a draft PR' }),
    );
    expect(useUi.getState().dialog).toEqual({ kind: 'openPr', spaceId: 'spc_1' });
    noUndefined();
  });

  it('saves a small edit in the main checkout, with no card', async () => {
    render(<ProjectDashboards projectId="p1" />);
    await screen.findByRole('heading', { name: 'Deploys' });
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Latest deploys' }), { key: 'ArrowDown' });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls('dashboards.files.save')).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('dashboards.changes.save')).toHaveLength(0);
  });
});

describe('Home’s shared repo', () => {
  const homeFiles = () => {
    files = [{ id: 'deploys', path: 'dashboards/deploys.json', title: 'Deploys', spec: base() }];
  };

  it('connects a repo picked from your repos, saying what happens first', async () => {
    homeFiles();
    render(<AppDashboards />);
    await userEvent.click(await screen.findByRole('button', { name: /Connect a repo for Home dashboards/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect a repo for Home dashboards' });
    await userEvent.click(await within(dialog).findByRole('option', { name: /acme\/dashboards/ }));
    const what = within(dialog).getByRole('list', { name: 'What connecting does' });
    expect(what.textContent).toContain(
      'Clones acme/dashboards into Strukt’s data folder, never inside a project.',
    );
    expect(what.textContent).toContain('Your dashboard on this Mac waits for you to share it.');
    noUndefined();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(calls('dashboards.repo.connect')).toEqual([{ repo: 'acme/dashboards', confirmed: true }]),
    );
    expect(await screen.findByText('acme/dashboards')).toBeTruthy();
    expect(screen.getByText('Shared with your team')).toBeTruthy();
  });

  it('pops the confirm card after a change, and opens the draft PR only on yes', async () => {
    homeFiles();
    repo = { ...repo, connected: true, repo: REPO, fetchedAt: Date.now(), headSha: 'a1' };
    render(<AppDashboards />);
    await screen.findByRole('heading', { name: 'Deploys' });
    await userEvent.click(screen.getByRole('button', { name: 'More for this dashboard' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const name = await screen.findByRole('dialog', { name: 'Rename dashboard' });
    const input = within(name).getByRole('textbox');
    await userEvent.clear(input);
    await userEvent.type(input, 'Releases');
    await userEvent.click(within(name).getByRole('button', { name: 'Rename' }));

    const card = await screen.findByRole('dialog', { name: 'Share this change with your team?' });
    expect(card.textContent).toContain('Strukt commits it on a new branch of acme/dashboards');
    expect(card.textContent).toContain('Strukt never merges it.');
    noUndefined();
    // Not now: it stays on this Mac, with a bar that says so.
    await userEvent.click(within(card).getByRole('button', { name: 'Keep it on this Mac' }));
    expect(calls('dashboards.repo.share')).toHaveLength(0);
    const bar = await screen.findByRole('status', { name: 'Your change' });
    expect(bar.textContent).toContain('Only on this Mac.');

    await userEvent.click(within(bar).getByRole('button', { name: 'Share…' }));
    const again = await screen.findByRole('dialog', { name: 'Share this change with your team?' });
    await userEvent.click(within(again).getByRole('button', { name: 'Commit and open draft PR' }));
    await waitFor(() =>
      expect(calls('dashboards.repo.share')).toEqual([{ dashboardId: 'deploys', confirmed: true }]),
    );
    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Your change' }).textContent).toContain(
        'Waiting for review in PR #4.',
      ),
    );
    expect(write.mock.calls.map(([p]) => p)).not.toContain('prs.markReady');
    noUndefined();
  });

  it('offers Keep mine or Take theirs when the default branch changed it too', async () => {
    homeFiles();
    repo = {
      ...repo,
      connected: true,
      repo: REPO,
      fetchedAt: Date.now(),
      headSha: 'a1',
      changes: [
        {
          dashboardId: 'deploys',
          title: 'Deploys',
          kind: 'changed',
          state: 'conflict',
          branch: 'strukt/dashboards/deploys',
          pr: { number: 2, url: 'https://github.com/acme/dashboards/pull/2' },
          error: null,
          updatedAt: 1,
        },
      ],
    };
    render(<AppDashboards />);
    const bar = await screen.findByRole('status', { name: 'Your change' });
    expect(bar.textContent).toContain(
      'Deploys changed on main while yours waited. Keep yours or take theirs.',
    );
    expect(screen.getByText('Changed on main too')).toBeTruthy();
    await userEvent.click(within(bar).getByRole('button', { name: 'Take theirs' }));
    await waitFor(() =>
      expect(calls('dashboards.repo.resolve')).toEqual([
        { dashboardId: 'deploys', keep: 'main', confirmed: true },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Your change' })).toBeNull());
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(calls('dashboards.repo.fetch')).toHaveLength(1));
    noUndefined();
  });
});
