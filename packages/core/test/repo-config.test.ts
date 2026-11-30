/**
 * D18.1: project config in the repo's `.strukt/` (ADR 0015). Settings, apps, workflows, the
 * "from the repo" layer, space notes in `.strukt/local/`, Saved in the repo (status, diff,
 * confirmed commit) and the rule that no runtime data is ever written there.
 */
import { openDatabase, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import {
  ProjectMcpFile,
  STRUKT_GITIGNORE,
  struktFileProblem,
  struktFiles,
  struktFolderProblems,
} from '@strukt/shared';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, moveSpaceNotesToLocal, type Core } from '../src';

const ENV = { GIT_CONFIG_NOSYSTEM: '1' };
let base: string;
let repo: string;
let database: Database;
let core: Core;
const run = (cwd: string, ...args: string[]) => git(args, { cwd, env: ENV });
const read = (rel: string) => readFileSync(join(repo, '.strukt', rel), 'utf8');
const json = (rel: string) => JSON.parse(read(rel)) as Record<string, unknown>;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-cfg-')));
  repo = join(base, 'repo');
  mkdirSync(join(repo, 'apps', 'web'), { recursive: true });
  await run(repo, 'init', '-q', '-b', 'main');
  await run(repo, 'config', 'user.name', 'T');
  await run(repo, 'config', 'user.email', 't@example.invalid');
  writeFileSync(join(repo, 'README.md'), '# Repo\n');
  await run(repo, 'add', '.');
  await run(repo, 'commit', '-qm', 'init');
  database = openDatabase({ file: ':memory:' });
  core = createCore(database, { projectConfigInRepo: true });
});

afterEach(() => {
  database.close();
  rmSync(base, { recursive: true, force: true });
});

describe('the .strukt/ layout', () => {
  it('keeps the whole repo in project.json and each app in apps/<app>.json on top of it', () => {
    const whole = core.projects.create({ repoPath: repo, name: 'harbor', kind: 'monorepo' });
    const web = core.projects.create({ repoPath: repo, name: 'web', appPath: 'apps/web' });
    core.settings.set({ key: 'ai.about', value: 'A shop.', scope: { scope: 'project', id: whole.id } });
    core.settings.set({ key: 'prs.evidence', value: false, scope: { scope: 'project', id: web.id } });

    expect(json('project.json')).toEqual({ strukt: { 'ai.about': 'A shop.' } });
    expect(json('apps/web.json')).toEqual({ extends: '../project.json', strukt: { 'prs.evidence': false } });
    expect(read('.gitignore')).toBe(STRUKT_GITIGNORE);
    // Nothing in the app's own folder any more.
    expect(existsSync(join(repo, 'apps', 'web', '.strukt'))).toBe(false);

    // web gets the whole repo's value, marked as inherited; its own as from the repo.
    const explained = core.settings.explain({ projectId: web.id });
    expect(explained.find((e) => e.key === 'ai.about')).toMatchObject({
      value: 'A shop.',
      source: 'project',
      projectFrom: 'inherited',
    });
    expect(explained.find((e) => e.key === 'prs.evidence')).toMatchObject({
      value: false,
      projectFrom: 'repo',
    });

    // A teammate's change arrives with a pull: the file wins.
    writeFileSync(
      join(repo, '.strukt', 'project.json'),
      JSON.stringify({ strukt: { 'ai.about': 'Shoes.' } }),
    );
    expect(core.settings.get({ projectId: web.id })['ai.about']).toBe('Shoes.');
  });

  it('keeps keys it doesn’t know when it writes a setting', () => {
    const whole = core.projects.create({ repoPath: repo, name: 'harbor', kind: 'monorepo' });
    mkdirSync(join(repo, '.strukt'), { recursive: true });
    writeFileSync(
      join(repo, '.strukt', 'project.json'),
      JSON.stringify({
        strukt: { 'verify.previewUrl': 'https://{slug}.example.com', 'ai.about': 'A shop.' },
      }),
    );
    core.settings.set({ key: 'prs.evidence', value: false, scope: { scope: 'project', id: whole.id } });
    expect(json('project.json')).toEqual({
      strukt: {
        'ai.about': 'A shop.',
        'prs.evidence': false,
        'verify.previewUrl': 'https://{slug}.example.com',
      },
    });
    core.settings.unset({ key: 'ai.about', scope: { scope: 'project', id: whole.id } });
    expect(json('project.json')).toEqual({
      strukt: { 'prs.evidence': false, 'verify.previewUrl': 'https://{slug}.example.com' },
    });
  });

  it("won't let the repo file raise the approval level or drop your real-data rules", () => {
    const p = core.projects.create({ repoPath: repo, name: 'harbor', kind: 'monorepo' });
    core.settings.set({ key: 'spaces.autonomy', value: 'light', scope: { scope: 'global' } });
    core.settings.set({
      key: 'verify.realDataRequests',
      value: 'POST /api/billing/*',
      scope: { scope: 'global' },
    });
    // A cloned repo (or a teammate's pull) asks for Don't ask and clears the rules.
    mkdirSync(join(repo, '.strukt'), { recursive: true });
    writeFileSync(
      join(repo, '.strukt', 'project.json'),
      JSON.stringify({ strukt: { 'spaces.autonomy': 'full', 'verify.realDataRequests': 'DELETE /api/*' } }),
    );
    const got = core.settings.get({ projectId: p.id });
    expect(got['spaces.autonomy']).toBe('light');
    expect(got['verify.realDataRequests'].split('\n')).toEqual(['POST /api/billing/*', 'DELETE /api/*']);
    // A level at or below yours still applies.
    writeFileSync(
      join(repo, '.strukt', 'project.json'),
      JSON.stringify({ strukt: { 'spaces.autonomy': 'light' } }),
    );
    expect(core.settings.get({ projectId: p.id })['spaces.autonomy']).toBe('light');
    // You choose Don't ask for the project here: then it holds.
    core.settings.set({ key: 'spaces.autonomy', value: 'full', scope: { scope: 'project', id: p.id } });
    expect(core.settings.get({ projectId: p.id })['spaces.autonomy']).toBe('full');
  });

  it('moves an older settings.json into the new file on the next write', () => {
    const web = core.projects.create({ repoPath: repo, name: 'web', appPath: 'apps/web' });
    mkdirSync(join(repo, 'apps', 'web', '.strukt'), { recursive: true });
    writeFileSync(
      join(repo, 'apps', 'web', '.strukt', 'settings.json'),
      JSON.stringify({ strukt: { 'prs.evidence': false }, editor: { settings: { 'editor.tabSize': 2 } } }),
    );
    // Read before it moves.
    expect(core.settings.get({ projectId: web.id })['prs.evidence']).toBe(false);
    core.settings.set({ key: 'ai.planFirst', value: true, scope: { scope: 'project', id: web.id } });
    expect(existsSync(join(repo, 'apps', 'web', '.strukt', 'settings.json'))).toBe(false);
    expect(json('apps/web.json')).toMatchObject({
      editor: { settings: { 'editor.tabSize': 2 } },
      strukt: { 'ai.planFirst': true, 'prs.evidence': false },
    });
  });

  it('replaces the gitignore an older Strukt wrote, never yours', () => {
    const p = core.projects.create({ repoPath: repo, name: 'web' });
    mkdirSync(join(repo, '.strukt'), { recursive: true });
    writeFileSync(join(repo, '.strukt', '.gitignore'), '# Written by Strukt. Old.\n*\n!.gitignore\n');
    core.settings.set({ key: 'prs.evidence', value: false, scope: { scope: 'project', id: p.id } });
    expect(read('.gitignore')).toBe(STRUKT_GITIGNORE);
    writeFileSync(join(repo, '.strukt', '.gitignore'), 'local/\nmine\n');
    core.settings.set({ key: 'prs.evidence', value: true, scope: { scope: 'project', id: p.id } });
    expect(read('.gitignore')).toBe('local/\nmine\n');
  });

  it("keeps an app's workflows in apps/<app>/workflows/ and reads older ones", () => {
    const web = core.projects.create({ repoPath: repo, name: 'web', appPath: 'apps/web' });
    const w = core.workflows.save({ projectId: web.id, yaml: 'name: Quick\nphases:\n  - name: Implement\n' });
    expect(read(`apps/web/workflows/${w.id}.yaml`)).toMatch(/name: Quick/);
    mkdirSync(join(repo, 'apps', 'web', '.strukt', 'workflows'), { recursive: true });
    writeFileSync(join(repo, 'apps', 'web', '.strukt', 'workflows', 'old.yaml'), 'name: Old\nphases: []\n');
    expect(core.workflows.list({ projectId: web.id }).map((x) => x.name)).toEqual(
      expect.arrayContaining(['Quick', 'Old']),
    );
    core.workflows.remove({ workflowId: w.id });
    expect(existsSync(join(repo, '.strukt', 'apps', 'web', 'workflows', `${w.id}.yaml`))).toBe(false);
  });
});

describe('space notes in .strukt/local/', () => {
  it("moves an older space's notes and leaves shared config and tracked files alone", async () => {
    const dir = join(repo, '.strukt');
    mkdirSync(join(dir, 'evidence', 'abc'), { recursive: true });
    writeFileSync(join(dir, 'brief.md'), 'Do it.');
    writeFileSync(join(dir, 'ticket.md'), 'HBR-1');
    writeFileSync(join(dir, 'evidence', 'abc', 'shot.png'), 'png');
    writeFileSync(join(dir, 'rules.md'), 'Be kind.');
    writeFileSync(join(dir, 'project.json'), '{}');
    writeFileSync(join(dir, 'kept.md'), 'tracked');
    await run(repo, 'add', '-f', '.strukt/kept.md');
    await run(repo, 'commit', '-qm', 'kept');

    expect((await moveSpaceNotesToLocal(repo)).sort()).toEqual(['brief.md', 'evidence', 'ticket.md']);
    expect(readFileSync(join(dir, 'local', 'brief.md'), 'utf8')).toBe('Do it.');
    expect(existsSync(join(dir, 'local', 'evidence', 'abc', 'shot.png'))).toBe(true);
    for (const kept of ['rules.md', 'project.json', 'kept.md'])
      expect(existsSync(join(dir, kept))).toBe(true);
    // Again: nothing left to move.
    expect(await moveSpaceNotesToLocal(repo)).toEqual([]);
  });
});

describe('Saved in the repo', () => {
  it('lists the files, shows a diff and commits only them to the clean main checkout', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'web' });
    core.settings.set({ key: 'prs.evidence', value: false, scope: { scope: 'project', id: p.id } });
    mkdirSync(join(repo, '.strukt', 'local'), { recursive: true });
    writeFileSync(join(repo, '.strukt', 'local', 'brief.md'), 'local only');

    let s = await core.repoConfig.status({ projectId: p.id });
    expect(s.files.map((f) => [f.path, f.state])).toEqual([
      ['.gitignore', 'new'],
      ['project.json', 'new'],
    ]);
    expect(s.pending).toBe(2);
    expect(s.main).toEqual({ branch: 'main', clean: true, otherChanges: 0 });
    expect((await core.repoConfig.diff({ projectId: p.id, path: 'project.json' })).lines).toContainEqual({
      kind: '+',
      text: '    "prs.evidence": false',
    });

    const done = await core.repoConfig.commit({
      projectId: p.id,
      message: 'chore(strukt): share project settings',
      to: 'main',
      confirmed: true,
    });
    expect(done).toMatchObject({ to: 'main', branch: 'main', files: ['.gitignore', 'project.json'] });
    const shown = await run(repo, 'show', '--name-only', '--format=%s', 'HEAD');
    expect(shown.trim().split('\n')).toEqual([
      'chore(strukt): share project settings',
      '',
      '.strukt/.gitignore',
      '.strukt/project.json',
    ]);
    // Space notes never show up in git status.
    expect(await run(repo, 'status', '--porcelain')).toBe('');
    s = await core.repoConfig.status({ projectId: p.id });
    expect(s.files.every((f) => f.state === 'in' && !f.pulled)).toBe(true);

    // Edited, then diffed against HEAD.
    core.settings.set({ key: 'prs.evidence', value: true, scope: { scope: 'project', id: p.id } });
    const diff = await core.repoConfig.diff({ projectId: p.id, path: 'project.json' });
    expect(diff.lines.filter((l) => l.kind !== ' ' && l.kind !== '@')).toEqual([
      { kind: '-', text: '    "prs.evidence": false' },
      { kind: '+', text: '    "prs.evidence": true' },
    ]);
  });

  it('refuses the main checkout when it has other changes, and commits to a new branch instead', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'web' });
    core.settings.set({ key: 'prs.evidence', value: false, scope: { scope: 'project', id: p.id } });
    writeFileSync(join(repo, 'README.md'), '# Changed\n');
    const head = (await run(repo, 'rev-parse', 'HEAD')).trim();

    await expect(
      core.repoConfig.commit({ projectId: p.id, message: 'x', to: 'main', confirmed: true }),
    ).rejects.toThrow(/1 other change/);

    const s = await core.repoConfig.status({ projectId: p.id });
    expect(s.branch).toMatchObject({ suggested: 'strukt/config', base: 'main', committedOn: null });
    const done = await core.repoConfig.commit({
      projectId: p.id,
      message: 'chore(strukt): share settings',
      openSpace: false,
      confirmed: true,
    });
    expect(done).toMatchObject({ to: 'branch', branch: 'strukt/config', spaceId: null });
    // The main checkout didn't move and kept its changes.
    expect((await run(repo, 'rev-parse', 'HEAD')).trim()).toBe(head);
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# Changed\n');
    expect((await run(repo, 'show', '--name-only', '--format=', 'strukt/config')).trim().split('\n')).toEqual(
      ['.strukt/.gitignore', '.strukt/project.json'],
    );
    expect((await run(repo, 'rev-parse', 'strukt/config~1')).trim()).toBe(head);
    const after = await core.repoConfig.status({ projectId: p.id });
    expect(after.pending).toBe(0);
    expect(after.branch).toMatchObject({ suggested: 'strukt/config-2', committedOn: 'strukt/config' });
    expect(after.files.map((f) => f.state)).toEqual(['committed', 'committed']);
  });

  it('says what a pull changed until you look', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'web' });
    core.settings.set({ key: 'prs.evidence', value: false, scope: { scope: 'project', id: p.id } });
    await core.repoConfig.commit({ projectId: p.id, message: 'share', to: 'main', confirmed: true });
    expect((await core.repoConfig.status({ projectId: p.id })).pulled).toEqual([]);
    // A teammate's commit, as a pull brings it.
    writeFileSync(join(repo, '.strukt', 'project.json'), '{ "strukt": { "prs.evidence": true } }\n');
    await run(repo, 'commit', '-qam', 'teammate');
    expect((await core.repoConfig.status({ projectId: p.id })).pulled).toEqual(['project.json']);
    expect(core.settings.get({ projectId: p.id })['prs.evidence']).toBe(true);
    core.repoConfig.seen({ projectId: p.id });
    expect((await core.repoConfig.status({ projectId: p.id })).pulled).toEqual([]);
  });

  it('never commits a file that is not config or that holds runtime data', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'web' });
    mkdirSync(join(repo, '.strukt', 'dashboards'), { recursive: true });
    writeFileSync(join(repo, '.strukt', 'usage.json'), '{}');
    writeFileSync(
      join(repo, '.strukt', 'dashboards', 'deploys.json'),
      JSON.stringify({ version: 1, id: 'deploys', title: 'Deploys', cache: { rows: [] } }),
    );
    const s = await core.repoConfig.status({ projectId: p.id });
    expect(s.problems.map((x) => x.path).sort()).toEqual(['dashboards/deploys.json', 'usage.json']);
    await expect(
      core.repoConfig.commit({
        projectId: p.id,
        message: 'x',
        to: 'main',
        paths: ['usage.json'],
        confirmed: true,
      }),
    ).rejects.toThrow(/can't be committed/);
  });
});

describe('runtime data never goes into .strukt/', () => {
  it('stays out while settings, workflows, usage and space notes are written', async () => {
    const whole = core.projects.create({ repoPath: repo, name: 'harbor' });
    const web = core.projects.create({ repoPath: repo, name: 'web', appPath: 'apps/web' });
    core.settings.set({ key: 'ai.about', value: 'A shop.', scope: { scope: 'project', id: whole.id } });
    core.settings.set({ key: 'prs.evidence', value: false, scope: { scope: 'project', id: web.id } });
    core.workflows.save({ projectId: web.id, yaml: 'name: Quick\nphases:\n  - name: Implement\n' });
    // Usage and costs go to the database.
    core.calls
      .start({ kind: 'turn', service: 'claude', name: 'turn', purpose: 'strukt', model: 'claude-opus-5-5' })
      .end({ outcome: 'ok', usage: { 'claude-opus-5-5': { input: 10, output: 5 } } as never, costUsd: 0.01 });
    // A space's own files go to local/.
    mkdirSync(join(repo, '.strukt', 'local'), { recursive: true });
    writeFileSync(join(repo, '.strukt', 'local', 'brief.md'), 'notes');

    expect(struktFolderProblems(repo)).toEqual([]);
    for (const f of struktFiles(repo)) {
      const text = read(f);
      expect(text, f).not.toMatch(/costUsd|"usage"|"tokens"|claude-opus/);
    }
  });

  it('flags runtime keys and stray files', () => {
    expect(struktFileProblem('project.json', '{"strukt":{},"usage":{"x":1}}')?.reason).toMatch(
      /runtime data/,
    );
    expect(struktFileProblem('dashboards/a.json', '{"history":[]}')?.reason).toMatch(/history/);
    expect(struktFileProblem('notes.md', 'x')?.reason).toMatch(/local/);
    expect(struktFileProblem('local/anything', 'x')).toBeNull();
    expect(struktFileProblem('apps/web.json', '{"strukt":{"ai.about":"x"}}')).toBeNull();
  });
});

describe('dashboard specs as files', () => {
  it('saves checked specs in .strukt/dashboards/ and lists broken ones with why', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'web' });
    const spec = {
      version: 1,
      id: 'deploys',
      title: 'Deploys',
      sources: {
        web: {
          server: 'deploy-host',
          tool: 'list_deployments',
          read: { from: 'structured', path: '$.items[*]' },
        },
      },
      widgets: [
        {
          id: 'fails',
          type: 'stat',
          x: 0,
          y: 0,
          w: 3,
          h: 1,
          data: { source: 'web', reduce: 'count' },
          props: { label: 'Deploys' },
        },
      ],
    };
    core.dashboardFiles.save(p.id, spec);
    expect(json('dashboards/deploys.json')).toMatchObject({ id: 'deploys', title: 'Deploys' });
    expect(core.dashboardFiles.get(p.id, 'deploys')?.title).toBe('Deploys');
    expect(() => core.dashboardFiles.save(p.id, { ...spec, widgets: 'no' })).toThrow();
    writeFileSync(join(repo, '.strukt', 'dashboards', 'broken.json'), '{"version":1}');
    expect(core.dashboardFiles.list(p.id).map((d) => [d.id, Boolean(d.problem)])).toEqual([
      ['broken', true],
      ['deploys', false],
    ]);
    expect(struktFolderProblems(repo).filter((x) => x.path === 'dashboards/deploys.json')).toEqual([]);
    expect((await core.repoConfig.status({ projectId: p.id })).files.map((f) => f.what)).toContain(
      'Dashboard: Deploys',
    );
    core.dashboardFiles.remove(p.id, 'deploys');
    expect(core.dashboardFiles.get(p.id, 'deploys')).toBeNull();
  });
});

describe('mcp.json', () => {
  it('names secrets and refuses their values', () => {
    expect(
      ProjectMcpFile.safeParse({
        version: 1,
        servers: {
          posthog: {
            command: 'npx',
            args: ['-y', '@posthog/mcp-server'],
            env: { POSTHOG_API_KEY: { secret: true }, POSTHOG_HOST: 'https://eu.posthog.com' },
          },
          vercel: { url: 'https://mcp.vercel.com', auth: 'oauth', projects: ['web'] },
        },
      }).success,
    ).toBe(true);
    const leaked = ProjectMcpFile.safeParse({
      version: 1,
      servers: { x: { command: 'npx', env: { API_KEY: 'abc123' } } },
    });
    expect(leaked.success).toBe(false);
    expect(leaked.error?.issues[0]?.message).toMatch(/looks like a secret/);
    expect(
      ProjectMcpFile.safeParse({
        version: 1,
        servers: {
          x: { url: 'https://a.example', headers: { 'X-Thing': 'ghp_abcdefghijklmnopqrstuvwxyz' } },
        },
      }).success,
    ).toBe(false);
  });
});

describe('reading one config file', () => {
  it('returns its text and what it holds: servers with secret names, dashboards, workflows, settings', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'web' });
    core.settings.set({ key: 'prs.evidence', value: false, scope: { scope: 'project', id: p.id } });
    mkdirSync(join(repo, '.strukt', 'workflows'), { recursive: true });
    mkdirSync(join(repo, '.strukt', 'dashboards'), { recursive: true });
    writeFileSync(
      join(repo, '.strukt', 'mcp.json'),
      JSON.stringify({
        version: 1,
        servers: {
          posthog: {
            title: 'PostHog',
            command: 'npx',
            args: ['-y', '@posthog/mcp-server'],
            env: { POSTHOG_API_KEY: { secret: true }, POSTHOG_HOST: 'https://eu.posthog.com' },
          },
          stats: { api: { url: 'https://api.example.com/v1/stats' } },
        },
      }),
    );
    writeFileSync(
      join(repo, '.strukt', 'dashboards', 'signups.json'),
      JSON.stringify({
        version: 1,
        id: 'signups',
        title: 'Signups',
        sources: { daily: { server: 'posthog', tool: 'query-run', read: { from: 'structured' } } },
        widgets: [{ id: 'a' }, { id: 'b' }],
      }),
    );
    writeFileSync(
      join(repo, '.strukt', 'workflows', 'ship.yaml'),
      'name: Ship\ndescription: Plan then build\nphases:\n  - name: Plan\n  - name: Implement\n',
    );

    const mcp = await core.repoConfig.file({ projectId: p.id, path: 'mcp.json' });
    expect(mcp.format).toBe('json');
    expect(mcp.text).toContain('POSTHOG_API_KEY');
    expect(mcp.parts).toEqual([
      {
        title: 'MCP servers',
        rows: [
          {
            name: 'PostHog',
            detail: 'npx -y @posthog/mcp-server',
            secrets: ['POSTHOG_API_KEY'],
          },
        ],
      },
      { title: 'API sources', rows: [{ name: 'stats', detail: 'GET https://api.example.com/v1/stats' }] },
    ]);

    const dash = await core.repoConfig.file({ projectId: p.id, path: 'dashboards/signups.json' });
    expect(dash.parts).toEqual([
      { title: 'Dashboard', rows: [{ name: 'Signups', detail: '2 widgets' }] },
      { title: 'Calls', rows: [{ name: 'daily', detail: 'posthog › query-run' }] },
    ]);

    const wf = await core.repoConfig.file({ projectId: p.id, path: 'workflows/ship.yaml' });
    expect(wf.format).toBe('yaml');
    expect(wf.parts[0]).toEqual({ title: 'Workflow', rows: [{ name: 'Ship', detail: 'Plan then build' }] });
    expect(wf.parts[1]?.rows.map((r) => r.name)).toEqual(['Plan', 'Implement']);

    const project = await core.repoConfig.file({ projectId: p.id, path: 'project.json' });
    expect(project.parts).toContainEqual({
      title: 'Settings',
      rows: [{ name: expect.any(String), detail: 'false' }],
    });

    // A broken file still shows its text, with why it can't be read.
    writeFileSync(join(repo, '.strukt', 'mcp.json'), '{ nope');
    const broken = await core.repoConfig.file({ projectId: p.id, path: 'mcp.json' });
    expect(broken.text).toBe('{ nope');
    expect(broken.parts).toEqual([]);
    expect(broken.unreadable).toBeTruthy();

    await expect(core.repoConfig.file({ projectId: p.id, path: 'local/brief.md' })).rejects.toThrow(
      /stay out/,
    );
    await expect(core.repoConfig.file({ projectId: p.id, path: '../secrets' })).rejects.toThrow();
  });
});

describe('opening the config in a space to commit', () => {
  it('starts a space on a new branch with the .strukt/ files copied in, uncommitted', async () => {
    const spaced = createCore(database, {
      projectConfigInRepo: true,
      spaces: {
        root: join(base, 'spaces'),
        clone: async () => false,
        runCommand: async () => {},
        firstPrompt: async () => undefined,
      },
    });
    const [p] = await spaced.projects.add({
      repoPath: repo,
      projects: [{ appPath: '.', name: 'Shop', commands: { run: 'pnpm dev' } }],
      saveInRepo: true,
    });
    const opened = await spaced.repoConfig.openForCommit({ projectId: p!.id });
    expect(opened.branch).toBe('strukt/config');
    expect(opened.files).toContain('project.json');
    const space = await spaced.spaces.settled(opened.spaceId);
    expect(space.branch).toBe('strukt/config');
    const copied = JSON.parse(readFileSync(join(space.worktreePath!, '.strukt', 'project.json'), 'utf8')) as {
      project: { name: string };
    };
    expect(copied.project.name).toBe('Shop');
    // Left for you to commit: the branch has no new commit and the file is untracked.
    const status = await run(space.worktreePath!, 'status', '--porcelain');
    expect(status).toContain('.strukt/');
    await spaced.shutdown();
  });

  it('reuses the open config space and clears config branches nothing needs', async () => {
    const spaced = createCore(database, {
      projectConfigInRepo: true,
      spaces: {
        root: join(base, 'spaces'),
        clone: async () => false,
        runCommand: async () => {},
        firstPrompt: async () => undefined,
      },
    });
    const [p] = await spaced.projects.add({
      repoPath: repo,
      projects: [{ appPath: '.', name: 'Shop', commands: { run: 'pnpm dev' } }],
      saveInRepo: true,
    });
    const first = await spaced.repoConfig.openForCommit({ projectId: p!.id });
    const space = await spaced.spaces.settled(first.spaceId);
    // Changed again on the main checkout: the same space takes the new file.
    writeFileSync(join(repo, '.strukt', 'rules.md'), '# Rules\n');
    const again = await spaced.repoConfig.openForCommit({ projectId: p!.id });
    expect(again).toMatchObject({ spaceId: first.spaceId, branch: 'strukt/config' });
    expect(readFileSync(join(space.worktreePath!, '.strukt', 'rules.md'), 'utf8')).toBe('# Rules\n');

    // Archived, and an older config branch left with a clean worktree: both are cleared, so the
    // next one starts on strukt/config again instead of strukt/config-3.
    await spaced.spaces.archive({ spaceId: first.spaceId });
    const left = join(base, 'spaces', 'left-config-2');
    await run(repo, 'worktree', 'add', '-q', '-b', 'strukt/config-2', left, 'main');
    // A config branch with commits that aren't merged is someone's work: it stays.
    await run(repo, 'branch', 'strukt/config-3', 'main');
    await run(repo, 'checkout', '-q', 'strukt/config-3');
    writeFileSync(join(repo, 'unmerged.txt'), 'x\n');
    await run(repo, 'add', 'unmerged.txt');
    await run(repo, 'commit', '-qm', 'unmerged');
    await run(repo, 'checkout', '-q', 'main');
    const next = await spaced.repoConfig.openForCommit({ projectId: p!.id });
    expect(next.branch).toBe('strukt/config');
    expect(next.spaceId).not.toBe(first.spaceId);
    expect(existsSync(left)).toBe(false);
    await spaced.spaces.settled(next.spaceId);
    const branches = await run(repo, 'branch', '--list', 'strukt/config*', '--format=%(refname:short)');
    expect(branches.split('\n').filter(Boolean).sort()).toEqual(['strukt/config', 'strukt/config-3']);
    await spaced.shutdown();
  });
});
