/**
 * D18.8: the Dashboards tab against a scripted bridge: create, rename, duplicate and delete;
 * move and resize keeping the grid valid; adding a widget offers only read-only tools; link
 * and JSON problems shown in place; Save writes the file; confirming the calls; leaving with
 * unsaved changes asks first.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parseDashboardSpec, safeParseDashboardSpec, type DashboardSpec } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectDashboards } from '../src/project/slots';
import { useDashboardFiles } from '../src/project/dashboards/useDashboardFiles';
import { overlaps } from '../src/project/dashboards/editing';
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
        args: { limit: 100 },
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

let pendingServers: unknown[] = [];
let files: { id: string; path: string; title: string; spec: DashboardSpec | null }[];
let write: ReturnType<typeof vi.fn>;
let query: ReturnType<typeof vi.fn>;
const original = window.strukt;

function bridge(sources: unknown[] = []) {
  query = vi.fn(async (path: string, input: { id?: string }) => {
    if (path === 'dashboards.files.list') return files.map((f) => ({ ...f }));
    if (path === 'mcp.forProject')
      return {
        servers: [
          {
            id: 'deploy-host',
            displayName: 'Deploy host',
            transport: 'stdio',
            status: 'connected',
            error: null,
            env: [],
            enabled: true,
            off: false,
            repoState: 'ok',
            confirmedAt: 1,
          },
        ],
        pending: pendingServers,
      };
    if (path === 'mcp.tools')
      return input.id === 'deploy-host'
        ? [
            { name: 'list_deployments', description: 'Lists them.', annotations: { readOnlyHint: true } },
            { name: 'get_build_logs', description: 'Logs.', annotations: { readOnlyHint: true } },
            { name: 'redeploy', description: 'Deploys again.' },
            {
              name: 'purge_cache',
              description: 'Purges.',
              annotations: { readOnlyHint: true, destructiveHint: true },
            },
          ]
        : [];
    if (path === 'dashboards.get') return { results: {}, sources, offline: false, updatedAt: null };
    if (path === 'dashboards.unmarkedCall')
      return {
        sourceId: 'deploys',
        serverId: 'deploy-host',
        server: 'Deploy host',
        project: null,
        tool: 'list_deployments',
        description: 'Lists them.',
        args: { limit: 100 },
        annotations: {},
        hash: 'a'.repeat(32),
        allowed: false,
      };
    throw new Error(`unexpected ${path}`);
  });
  write = vi.fn(async (path: string, input: { spec?: DashboardSpec; id?: string; create?: boolean }) => {
    if (path === 'dashboards.files.save') {
      const parsed = parseDashboardSpec(input.spec);
      if (input.create && files.some((f) => f.id === parsed.id)) throw new Error('taken');
      files = [
        ...files.filter((f) => f.id !== parsed.id),
        { id: parsed.id, path: `dashboards/${parsed.id}.json`, title: parsed.title, spec: parsed },
      ].sort((a, b) => a.id.localeCompare(b.id));
      return parsed;
    }
    if (path === 'dashboards.files.remove') {
      files = files.filter((f) => f.id !== input.id);
      return { ok: true };
    }
    if (path === 'dashboards.approve') return { approved: ['deploys'], refused: [] };
    if (path === 'dashboards.allowUnmarked') return { allowed: 'deploys' };
    if (path === 'dashboards.test') return { rows: [{ name: 'web' }], truncated: false, error: null };
    if (path === 'dashboards.refresh') return {};
    if (path === 'dashboards.files.copy')
      return { dashboardId: 'deploys', title: 'Deploys', path: 'dashboards/deploys.json', sources: 1 };
    throw new Error(`unexpected ${path}`);
  });
  window.strukt = { ...original!, query: query as never, write: write as never };
}

const saved = () =>
  write.mock.calls
    .filter(([p]) => p === 'dashboards.files.save')
    .map(([, i]) => i as { spec: DashboardSpec });
const noUndefined = () => expect(document.body.textContent).not.toMatch(/undefined|NaN/);

beforeEach(() => {
  files = [{ id: 'deploys', path: 'dashboards/deploys.json', title: 'Deploys', spec: base() }];
  useDashboardFiles.setState({ scope: null, files: null, error: null, opening: null });
  useUi.setState({ leaveGuard: null, route: { project: 'p1', tab: 'dashboards' } });
  bridge();
});
afterEach(() => {
  window.strukt = original;
});

async function openEdit() {
  render(<ProjectDashboards projectId="p1" />);
  await screen.findByRole('heading', { name: 'Deploys' });
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
  await screen.findByRole('button', { name: 'Save' });
}

describe('a dashboard whose server is not added', () => {
  it('says which server it needs and adds it from the repo entry, asking first', async () => {
    const mail = parseDashboardSpec({
      ...base(),
      id: 'mail',
      title: 'Email',
      sources: { deploys: { ...base().sources.deploys!, server: 'resend' } },
    });
    files = [{ id: 'mail', path: 'dashboards/mail.json', title: 'Email', spec: mail }];
    pendingServers = [
      {
        key: 'resend',
        dismissKey: 'repo-server:/r:resend',
        displayName: 'Resend',
        reason: 'new',
        hash: 'h1',
        preview: {
          id: 'resend',
          displayName: 'Resend',
          transport: 'stdio',
          command: 'uvx resend-mcp',
          env: [{ name: 'RESEND_API_KEY', value: null, secret: true }],
          runs: 'Downloads the package from PyPI and runs it on your Mac.',
          warnings: [],
        },
        secrets: ['RESEND_API_KEY'],
        oauth: false,
      },
    ];
    bridge();
    const confirm = write;
    write = vi.fn(async (path: string, input: unknown) =>
      path === 'mcp.confirmFromRepo' ? {} : (confirm as (p: string, i: unknown) => unknown)(path, input),
    );
    window.strukt = { ...window.strukt!, write: write as never };
    render(<ProjectDashboards projectId="p1" />);
    await screen.findByRole('heading', { name: 'Email' });
    const needs = await screen.findByLabelText('Servers this dashboard needs');
    // Decision 6: the owner's words for the headline, ADR 0026's buttons.
    expect(within(needs).getByText('Connect Resend to view this dashboard.')).toBeTruthy();
    expect(within(needs).getByText(/waiting for you to confirm it on this Mac/)).toBeTruthy();
    // The list says it too, not only the open dashboard.
    expect(screen.getAllByText('Needs the Resend MCP server').length).toBeGreaterThan(0);
    await userEvent.click(within(needs).getByRole('button', { name: 'Review and add' }));
    const dialog = await screen.findByRole('dialog');
    // Asks first: the exact command, and why it wants the key.
    expect(within(dialog).getByText('uvx resend-mcp')).toBeTruthy();
    expect(
      within(dialog).getByText(
        'The Resend server needs your Resend API key to reach your account. It stays in your Keychain.',
      ),
    ).toBeTruthy();
    expect(write).not.toHaveBeenCalledWith('mcp.confirmFromRepo', expect.anything());
    await userEvent.type(within(dialog).getByLabelText('RESEND_API_KEY'), 're_1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Run it and connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.confirmFromRepo', {
        projectId: 'p1',
        key: 'resend',
        hash: 'h1',
        secrets: { RESEND_API_KEY: 're_1' },
        confirmed: true,
      }),
    );
    expect(document.body.textContent).not.toMatch(/undefined/);
    pendingServers = [];
  });
});

describe('Dashboards tab', () => {
  it('creates a blank dashboard, renames, duplicates and deletes after a confirm', async () => {
    render(<ProjectDashboards projectId="p1" />);
    await screen.findByRole('heading', { name: 'Deploys' });
    noUndefined();

    // New dashboard: a blank file, opened in Edit.
    await userEvent.click(screen.getByRole('button', { name: /Blank dashboard/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Release health');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('dashboards.files.save', {
        projectId: 'p1',
        spec: expect.objectContaining({ id: 'release-health', title: 'Release health', widgets: [] }),
        create: true,
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Release health' })).toBeTruthy();
    expect(screen.getByText('No widgets yet')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Rename from the menu: same file, new title.
    await userEvent.click(screen.getByRole('button', { name: 'More for this dashboard' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const rename = await screen.findByRole('dialog');
    const name = within(rename).getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Releases');
    await userEvent.click(within(rename).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(files.find((f) => f.id === 'release-health')?.title).toBe('Releases'));

    // Duplicate.
    await userEvent.click(screen.getByRole('button', { name: 'More for this dashboard' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(() => expect(files.map((f) => f.id)).toContain('release-health-copy'));

    // Delete asks first.
    await userEvent.click(screen.getByRole('button', { name: 'More for this dashboard' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const del = await screen.findByRole('dialog');
    expect(
      within(del).getByText(/This deletes \.strukt\/dashboards\/release-health-copy\.json/),
    ).toBeTruthy();
    expect(write).not.toHaveBeenCalledWith('dashboards.files.remove', expect.anything());
    await userEvent.click(within(del).getByRole('button', { name: 'Delete dashboard' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('dashboards.files.remove', {
        projectId: 'p1',
        id: 'release-health-copy',
      }),
    );
    noUndefined();
  });

  it('moves and resizes with the keyboard, keeps the grid valid, undoes, and saves the file', async () => {
    await openEdit();
    const move = screen.getByRole('button', { name: 'Move Deploys, 14 days' });
    move.focus();
    // Right into the list: the list makes room below.
    for (let i = 0; i < 4; i++) fireEvent.keyDown(move, { key: 'ArrowRight' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Resize Deploys, 14 days' }), { key: 'ArrowDown' });
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(screen.getByText(/Column 5, row 1, 3 columns wide, 2 rows tall/)).toBeTruthy();

    // Undo one step, redo it.
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await userEvent.click(screen.getByRole('button', { name: 'Redo' }));

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved()).toHaveLength(1));
    const spec = saved()[0]!.spec;
    expect(safeParseDashboardSpec(spec).success).toBe(true);
    expect(spec.widgets.find((w) => w.id === 'total')).toMatchObject({ x: 4, y: 0, w: 3, h: 2 });
    for (const a of spec.widgets)
      for (const b of spec.widgets) if (a !== b) expect(overlaps(a, b)).toBe(false);
    expect(await screen.findByText('Saved .strukt/dashboards/deploys.json')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Open Saved in the repo' }));
    // It opens the project's settings on that tab.
    expect(useUi.getState().settingsProjectTab).toBe('repo');
    noUndefined();
  });

  it('adds a widget offering only read-only tools, mapped to fields', async () => {
    await openEdit();
    // Named by its label, so it keeps the name when a narrow window shows only its icon.
    expect(screen.getByRole('button', { name: 'Add widget' }).getAttribute('aria-label')).toBe('Add widget');
    await userEvent.click(screen.getByRole('button', { name: /Add widget/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /^Table/ }));
    await userEvent.click(within(dialog).getByLabelText('A new source'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Server' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /deploy/i }));
    const tools = await within(dialog).findByRole('radiogroup');
    const offered = within(tools)
      .getAllByRole('radio')
      .map((r) => (r as HTMLInputElement).value);
    expect(offered).toEqual(['list_deployments', 'get_build_logs']);
    await userEvent.click(within(tools).getByLabelText(/get_build_logs/));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    await userEvent.clear(within(dialog).getByLabelText('Widget title'));
    await userEvent.type(within(dialog).getByLabelText('Widget title'), 'Build logs');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add widget' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('complementary', { name: 'Edit Build logs' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved()).toHaveLength(1));
    const spec = saved()[0]!.spec;
    const added = spec.widgets.find((w) => w.id === 'build-logs')!;
    expect(added).toMatchObject({ type: 'table', x: 0, y: 2, w: 12 });
    const src = (added as { data: { source: string } }).data.source;
    expect(spec.sources[src]).toMatchObject({ server: 'deploy-host', tool: 'get_build_logs' });
    noUndefined();
  });

  it('refuses links that are not http or https, with the reason in place', async () => {
    await openEdit();
    await userEvent.click(screen.getByRole('button', { name: 'Move Deploys, 14 days' }));
    const insp = screen.getByRole('complementary', { name: 'Edit Deploys, 14 days' });
    const opens = within(insp).getByLabelText('Opens');
    await userEvent.type(opens, 'javascript:alert(1)');
    expect(within(insp).getByText(/Use a whole http or https address/)).toBeTruthy();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    await userEvent.clear(opens);
    fireEvent.change(opens, { target: { value: 'https://example.com/deploys' } });
    expect(screen.getByText('Unsaved changes')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Move Latest deploys' }));
    const list = screen.getByRole('complementary', { name: 'Edit Latest deploys' });
    const link = within(list).getByLabelText('Link for each item');
    fireEvent.change(link, { target: { value: 'https://{{host}}/items' } });
    expect(within(list).getByText(/host must be written out/)).toBeTruthy();
    fireEvent.change(link, { target: { value: 'https://example.com/items/{{id}}' } });
    expect(within(list).queryByText(/host must be written out/)).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved()).toHaveLength(1));
    const spec = saved()[0]!.spec;
    expect(spec.widgets.find((w) => w.id === 'total')!.props).toMatchObject({
      link: 'https://example.com/deploys',
    });
    expect(spec.sources.deploys!.link).toBe('https://example.com/items/{{id}}');
  });

  it('shows JSON problems in place and applies valid JSON', async () => {
    await openEdit();
    await userEvent.click(screen.getByRole('radio', { name: 'View JSON' }));
    const box = screen.getByLabelText('.strukt/dashboards/deploys.json');
    const spec = JSON.parse((box as HTMLTextAreaElement).value) as DashboardSpec;
    fireEvent.change(box, { target: { value: '{ "version": 1,' } });
    const problems = screen.getByRole('alert', { name: 'Problems in the JSON' });
    expect(within(problems).getByText('This is not valid JSON.')).toBeTruthy();
    const overlapping = { ...spec, widgets: spec.widgets.map((w) => ({ ...w, x: 0, y: 0 })) };
    fireEvent.change(box, { target: { value: JSON.stringify(overlapping) } });
    expect(screen.getByText(/Overlaps total/)).toBeTruthy();
    fireEvent.change(box, { target: { value: JSON.stringify({ ...spec, title: 'Deploys this week' }) } });
    expect(screen.queryByRole('alert', { name: 'Problems in the JSON' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Deploys this week' })).toBeTruthy();
    noUndefined();
  });

  it('asks before leaving with unsaved changes', async () => {
    await openEdit();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Latest deploys' }), { key: 'ArrowDown' });
    act(() => useUi.getState().go({ project: 'p1', tab: 'overview' }));
    const dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' });
    expect(useUi.getState().route).toEqual({ project: 'p1', tab: 'dashboards' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(useUi.getState().route).toEqual({ project: 'p1', tab: 'overview' }));
    expect(saved()).toHaveLength(0);
  });

  it('copies a dashboard to Home after a confirm that says where its calls go', async () => {
    render(<ProjectDashboards projectId="p1" />);
    await screen.findByRole('heading', { name: 'Deploys' });
    await userEvent.click(screen.getByRole('button', { name: 'More for this dashboard' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Copy to Home' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/wait for you to confirm them in Home/)).toBeTruthy();
    expect(write).not.toHaveBeenCalledWith('dashboards.files.copy', expect.anything());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy to Home' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('dashboards.files.copy', {
        from: 'p1',
        to: null,
        dashboardId: 'deploys',
      }),
    );
    expect(await screen.findByText('Copied Deploys to Home as dashboards/deploys.json')).toBeTruthy();
    noUndefined();
  });

  it('confirms the calls after showing server, tool and arguments', async () => {
    bridge([
      {
        id: 'deploys',
        server: 'deploy-host',
        tool: 'list_deployments',
        resource: null,
        state: 'needs_approval',
        error: null,
        updatedAt: null,
        rows: 0,
        truncated: false,
      },
    ]);
    render(<ProjectDashboards projectId="p1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Review the calls' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Deploy host')).toBeTruthy();
    expect(within(dialog).getByText('list_deployments')).toBeTruthy();
    expect(within(dialog).getByText(/"limit": 100/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm the call' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('dashboards.approve', { projectId: 'p1', dashboardId: 'deploys' }),
    );
  });

  it('allows a call of a tool not marked read-only only after a card that says so', async () => {
    bridge([
      {
        id: 'deploys',
        server: 'deploy-host',
        tool: 'list_deployments',
        resource: null,
        state: 'unmarked',
        error:
          "list_deployments isn't marked read-only, so refresh calls it only if you allow this exact call.",
        updatedAt: null,
        rows: 0,
        truncated: false,
      },
    ]);
    render(<ProjectDashboards projectId="p1" />);
    expect(await screen.findByText(/isn’t marked read-only, so it refreshes only if you allow/)).toBeTruthy();
    // It isn't one of the calls the dashboard's confirm covers.
    expect(screen.queryByRole('button', { name: 'Review the calls' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Review the call' }));
    const dialog = await screen.findByRole('dialog', { name: 'Allow list_deployments?' });
    expect(within(dialog).getByText(/can’t tell whether calling it changes anything/)).toBeTruthy();
    expect(within(dialog).getByText('Not marked read-only')).toBeTruthy();
    expect(within(dialog).getByText(/"limit": 100/)).toBeTruthy();
    expect(write).not.toHaveBeenCalledWith('dashboards.allowUnmarked', expect.anything());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Allow this call' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('dashboards.allowUnmarked', {
        projectId: 'p1',
        dashboardId: 'deploys',
        sourceId: 'deploys',
        hash: 'a'.repeat(32),
      }),
    );
    expect(await screen.findByText(/Allowed this call of list_deployments/)).toBeTruthy();
    noUndefined();
  });

  it('says when a dashboard reads a result with AI', async () => {
    render(<ProjectDashboards projectId="p1" />);
    expect(await screen.findByText(/1 call, no AI/)).toBeTruthy();
    cleanup();
    const spec = base();
    spec.sources.deploys!.read = { from: 'model', fields: ['name', 'state'] };
    files = [{ id: 'deploys', path: 'dashboards/deploys.json', title: 'Deploys', spec }];
    useDashboardFiles.setState({ scope: null, files: null, error: null, opening: null });
    render(<ProjectDashboards projectId="p1" />);
    expect(await screen.findByText(/1 call, AI reads a result only when it changes/)).toBeTruthy();
    noUndefined();
  });

  it('tests a source once from the inspector', async () => {
    await openEdit();
    await userEvent.click(screen.getByRole('button', { name: 'Move Latest deploys' }));
    await userEvent.click(screen.getByRole('button', { name: 'Test this source' }));
    expect(await screen.findByText(/1 row in/)).toBeTruthy();
    expect(write).toHaveBeenCalledWith('dashboards.test', {
      projectId: 'p1',
      source: expect.objectContaining({ server: 'deploy-host', tool: 'list_deployments' }),
    });
  });
});
