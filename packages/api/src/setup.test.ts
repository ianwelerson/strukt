import { memorySecretStore } from '@strukt/providers';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let d: TestDaemon | undefined;
afterEach(async () => {
  await d?.close();
  d = undefined;
});

describe('setup and moving settings (D17)', () => {
  it('saves the API key through the daemon and never returns it', async () => {
    const secrets = memorySecretStore();
    d = await startTestDaemon({
      secrets,
      setup: { checkAiKey: async () => ({ ok: true, models: ['claude-opus-5-5'] }) },
    });
    const api = d.client().api;
    expect(await api.setup.state.query()).toMatchObject({ done: false, projects: 0 });
    const saved = await api.setup.saveAiKey.mutate({ key: 'sk-ant-api03-abcdefghijklmnopqrstuv' });
    expect(JSON.stringify(saved)).not.toContain('abcdefghij');
    expect(await secrets.get('anthropic.apiKey')).toBe('sk-ant-api03-abcdefghijklmnopqrstuv');
    await api.setup.finish.mutate();
    expect((await api.setup.state.query()).done).toBe(true);
  });

  it('lists the repos in the code folder for Add a project, with the projects each has, and only reads', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'strukt-code-'));
    try {
      for (const r of ['web', 'team/board', 'notes'])
        mkdirSync(join(folder, r, r === 'notes' ? 'docs' : '.git'), { recursive: true });
      // Deeper than one level below the folder is not looked at.
      mkdirSync(join(folder, 'a/b/deep/.git'), { recursive: true });
      d = await startTestDaemon();
      const api = d.client().api;
      expect(await api.setup.codeRepos.query()).toEqual({ folder: '', folders: [], repos: [] });
      await api.settings.set.mutate({ key: 'setup.codeFolder', value: folder });
      d.core.projects.create({ repoPath: join(folder, 'web'), name: 'web' });
      expect(await api.setup.codeRepos.query()).toEqual({
        folder,
        folders: [folder],
        repos: [
          { name: 'board', path: join(folder, 'team/board'), folder, projects: 0 },
          { name: 'web', path: join(folder, 'web'), folder, projects: 1 },
        ],
      });
      // A code folder that is gone lists nothing.
      rmSync(folder, { recursive: true, force: true });
      expect((await api.setup.codeRepos.query()).repos).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('looks for projects in more folders, and beside the projects you added, without moving them', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-folders-')));
    try {
      for (const r of ['code/web', 'side/api', 'loose/app', 'loose/lib'])
        mkdirSync(join(root, r, '.git'), { recursive: true });
      const code = join(root, 'code');
      const side = join(root, 'side');
      const loose = join(root, 'loose');
      d = await startTestDaemon();
      const api = d.client().api;
      await api.settings.set.mutate({ key: 'setup.codeFolder', value: code });
      expect((await api.setup.addProjectFolder.mutate({ folder: side })).repos).toEqual([
        { name: 'api', path: join(side, 'api') },
      ]);
      await expect(api.setup.addProjectFolder.mutate({ folder: join(root, 'nope') })).rejects.toThrow(
        "doesn't exist",
      );
      expect(await api.setup.projectFolders.query()).toEqual([
        { path: code, default: true, problem: null },
        { path: side, default: false, problem: null },
      ]);
      expect(await api.setup.state.query()).toMatchObject({ codeFolder: code, projectFolders: [side] });
      // A project added from another folder: the repos beside it show up too.
      d.core.projects.create({ repoPath: join(loose, 'app'), name: 'app' });
      const listed = await api.setup.codeRepos.query();
      expect(listed.folders).toEqual([code, side]);
      expect(listed.repos.map((r) => [r.name, r.folder, r.projects])).toEqual([
        ['web', code, 0],
        ['api', side, 0],
        ['app', loose, 1],
        ['lib', loose, 0],
      ]);
      await expect(api.setup.removeProjectFolder.mutate({ folder: code })).rejects.toThrow('default');
      expect(await api.setup.removeProjectFolder.mutate({ folder: side })).toEqual({ folders: [code] });
      // The folder list belongs to this Mac: it never travels in an export.
      await api.setup.addProjectFolder.mutate({ folder: side });
      expect((await api.settings.export.query()).app).not.toHaveProperty('setup.projectFolders');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('exports without secrets and imports by showing each difference first, merging lists', async () => {
    d = await startTestDaemon();
    const api = d.client().api;
    const p = d.core.projects.create({ repoPath: '/code/web', name: 'web' });
    await api.settings.set.mutate({ key: 'prs.oneCommit', value: false });
    await api.settings.set.mutate({ key: 'review.syncOff', value: ['github'] });
    await api.settings.set.mutate({
      key: 'ai.about',
      value: 'A pricing site.',
      scope: { scope: 'project', id: p.id },
    });
    await api.settings.set.mutate({ key: 'setup.codeFolder', value: '/Users/me/Workspace' });
    const file = await api.settings.export.query();
    expect(file).toMatchObject({ strukt: 'settings', version: 1, app: { 'prs.oneCommit': false } });
    expect(file.app).not.toHaveProperty('setup.codeFolder');
    expect(file.projects[0]).toMatchObject({ name: 'web', settings: { 'ai.about': 'A pricing site.' } });

    // Another Mac: a different list value, the same project, another default.
    await api.settings.reset.mutate({ confirm: true });
    await api.settings.unset.mutate({ key: 'ai.about', scope: { scope: 'project', id: p.id } });
    await api.settings.set.mutate({ key: 'review.syncOff', value: ['gitlab'] });
    const text = JSON.stringify(file);
    const { changes } = await api.settings.importPreview.query({ text });
    expect(changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ area: 'setting', where: 'App', key: 'prs.oneCommit', incoming: false }),
        expect.objectContaining({ key: 'review.syncOff', incoming: ['gitlab', 'github'], merge: true }),
        expect.objectContaining({ where: 'web', key: 'ai.about', incoming: 'A pricing site.' }),
      ]),
    );
    expect(d.core.settings.get()['prs.oneCommit']).toBe(true);
    const result = await api.settings.import.mutate({ text });
    expect(result.applied).toBeGreaterThanOrEqual(3);
    expect(d.core.settings.get()['review.syncOff']).toEqual(['gitlab', 'github']);
    expect(d.core.settings.get({ projectId: p.id })['ai.about']).toBe('A pricing site.');
    await expect(api.settings.importPreview.query({ text: '{"nope":1}' })).rejects.toThrow(
      /not a Strukt settings file/,
    );
  });

  it("carries Home's app dashboards to another Mac: specs only, projects matched by repo, merged after a preview", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'strukt-export-dash-'));
    const other = mkdtempSync(join(tmpdir(), 'strukt-import-dash-'));
    try {
      d = await startTestDaemon({ dataDir: dir });
      const web = d.core.projects.create({ repoPath: '/code/web', name: 'web' });
      const spec = (id: string, title: string, project?: string) => ({
        version: 1,
        id,
        title,
        sources: {
          deploys: {
            ...(project ? { project } : {}),
            server: 'deploys',
            tool: 'list_deployments',
            read: { from: 'structured' },
          },
          tickets: { server: 'tickets', tool: 'search', read: { from: 'structured' } },
        },
        widgets: [
          {
            id: 'n',
            type: 'stat',
            x: 0,
            y: 0,
            w: 3,
            h: 1,
            data: { source: 'deploys', reduce: 'count' },
            props: { label: 'Deploys' },
          },
        ],
      });
      d.core.appDashboardFiles.save(spec('prod', 'Production', web.id));
      d.core.appDashboardFiles.save(spec('support', 'Support'));
      const file = await d.client().api.settings.export.query();
      expect(file.dashboards).toHaveLength(2);
      expect(file.dashboards![0]).toMatchObject({
        spec: { id: 'prod', sources: { deploys: { project: web.id } } },
        projects: { [web.id]: { repo: 'web', appPath: '.' } },
      });
      // The spec and where its projects are; never rows, approvals or data ages.
      for (const entry of file.dashboards!) expect(Object.keys(entry).sort()).toEqual(['projects', 'spec']);
      expect(JSON.stringify(file.dashboards)).not.toMatch(/"rows"|"updatedAt"|"approved"/);
      await d.close();

      // Another Mac: web has another id, Support is already there with a change, Prod is new.
      d = await startTestDaemon({ dataDir: other });
      const api = d.client().api;
      const here = d.core.projects.create({ repoPath: '/Users/me/code/web', name: 'Web app' });
      expect(here.id).not.toBe(web.id);
      d.core.appDashboardFiles.save(spec('support', 'Support, mine'));
      d.core.appDashboardFiles.save(spec('mine', 'Mine'));
      const text = JSON.stringify(file);
      const { changes } = await api.settings.importPreview.query({ text });
      const rows = changes.filter((c) => c.area === 'dashboard');
      expect(rows).toEqual([
        expect.objectContaining({ key: 'prod', where: 'Production', current: null }),
        expect.objectContaining({ key: 'support', where: 'Support', current: 'yours' }),
      ]);
      expect(d.core.appDashboardFiles.get('prod')).toBeNull();
      await api.settings.import.mutate({ text });
      expect(d.core.appDashboardFiles.get('prod')!.sources.deploys).toMatchObject({ project: here.id });
      expect(d.core.appDashboardFiles.get('support')!.title).toBe('Support');
      // Merged, not replaced: yours stays.
      expect(d.core.appDashboardFiles.list().map((f) => f.id)).toEqual(['mine', 'prod', 'support']);
      // Nothing left to change on a second look.
      const again = await api.settings.importPreview.query({ text });
      expect(again.changes.filter((c) => c.area === 'dashboard')).toEqual([]);
      await d.close();

      // A Mac without web: the dashboard that reads its servers waits until you add it.
      d = await startTestDaemon({ dataDir: mkdtempSync(join(other, 'third-')) });
      const third = await d.client().api.settings.importPreview.query({ text });
      expect(third.changes.find((c) => c.key === 'prod')).toMatchObject({
        skipped: expect.stringContaining('web'),
      });
      expect(third.changes.find((c) => c.key === 'support')!.skipped).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('explains, promotes and validates workflows', async () => {
    d = await startTestDaemon();
    const api = d.client().api;
    const p = d.core.projects.create({ repoPath: '/code/web', name: 'web' });
    await api.settings.set.mutate({
      key: 'prs.evidence',
      value: false,
      scope: { scope: 'project', id: p.id },
    });
    const row = (await api.settings.explain.query({ projectId: p.id })).find((e) => e.key === 'prs.evidence');
    expect(row).toMatchObject({ source: 'project', value: false });
    await api.settings.promote.mutate({
      key: 'prs.evidence',
      from: { scope: 'project', id: p.id },
      to: 'app',
    });
    expect(d.core.settings.storedAt('global', '')).toMatchObject({ 'prs.evidence': false });
    expect(await api.workflows.validate.query({ yaml: 'not: [valid' })).toMatchObject({ ok: false });
  });
});
