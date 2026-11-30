/**
 * A realistic workspace for the budget tests and the soak, run by the packaged app's own engine:
 * real git repos, projects with a run command that keeps printing, spaces on their own worktrees,
 * a read-only MCP server (perf/fake-mcp.mjs) with a dashboard in the project and one in Home, and
 * the scripted fake agent (STRUKT_FAKE_AGENT=1), so no AI tokens are ever spent.
 *
 * Strukt's data lives in a short temp folder (the daemon's socket path must stay under 104
 * characters) set as STRUKT_HOME, so nothing touches your own Strukt data. HOME stays yours:
 * the app's safe storage needs your login keychain, and a missing one asks you to create it.
 */
import { connectDaemon, stopDaemon, type DaemonClient } from '@strukt/api';
import { struktPaths } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const appPath = path.resolve(import.meta.dirname, `../out/Strukt-darwin-${process.arch}/Strukt.app`);
export const executablePath = path.join(appPath, 'Contents/MacOS/Strukt');
export const launcher = path.join(appPath, 'Contents/Resources/runtime/bin/strukt');
export const fakeMcp = path.join(import.meta.dirname, 'fake-mcp.mjs');

export interface FixtureOptions {
  /** How many projects (one repo each) and spaces; spaces go round the projects. */
  projects?: number;
  spaces?: number;
  /** Files in each repo, each a few hundred lines of TypeScript. */
  files?: number;
  /** Lines in each file. */
  lines?: number;
  /** A run command that prints a line every this many seconds; 0 for none. */
  runEverySeconds?: number;
}

export interface FixtureSpace {
  id: string;
  title: string;
  projectId: string;
  folder: string;
}

export interface Fixture {
  home: string;
  env: NodeJS.ProcessEnv;
  client: DaemonClient;
  projects: { id: string; name: string; repo: string }[];
  spaces: FixtureSpace[];
  /** Connects again, after the engine was restarted (by the app, say). */
  reconnect(): Promise<DaemonClient>;
  /** Stops the engine; the next app launch starts it again. */
  stopEngine(): Promise<void>;
  /** Stops the engine (and the editor server and agents with it), then removes the folder. */
  dispose(options?: { keep?: boolean }): Promise<void>;
}

/** A TypeScript file long enough that the editor has real work to render. */
export function source(i: number, lines = 300): string {
  const out = [`// File ${i}`, `export interface Row${i} { id: number; name: string; tags: string[] }`];
  for (let n = 0; n < lines; n++)
    out.push(`export const value${i}_${n}: Row${i} = { id: ${n}, name: 'row ${n}', tags: ['a', 'b'] };`);
  return `${out.join('\n')}\n`;
}

export const fileName = (i: number) => `file-${String(i).padStart(2, '0')}.ts`;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Soak', '-c', 'user.email=soak@example.com', ...args], {
    cwd,
    stdio: 'pipe',
  });

/** The environment the engine and the app run with. */
export function fixtureEnv(home: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    STRUKT_HOME: home,
    STRUKT_FAKE_AGENT: '1',
    // API sources on api.soak.test are answered in memory by the engine (apps/daemon/src/fakeApi.ts).
    STRUKT_FAKE_API: '1',
    // Today's calendar on calendar.soak.test, answered in memory (apps/daemon/src/fakeCalendar.ts).
    STRUKT_FAKE_CALENDAR: '1',
    GIT_AUTHOR_NAME: 'Soak',
    GIT_AUTHOR_EMAIL: 'soak@example.com',
    GIT_COMMITTER_NAME: 'Soak',
    GIT_COMMITTER_EMAIL: 'soak@example.com',
  };
}

/** Starts the bundled engine through the bundled CLI and connects. */
export async function startEngine(home: string, env: NodeJS.ProcessEnv): Promise<DaemonClient> {
  execFileSync(launcher, ['daemon', 'start'], { env, stdio: 'pipe' });
  const connection = await connectDaemon(struktPaths(home), 10_000);
  if (!connection) throw new Error("The engine didn't answer after starting.");
  return connection.client;
}

/** The app-wide server's marker in its arguments, so the soak can find (and kill) its process. */
export const APP_SERVER_MARKER = 'strukt-soak-app-builds';
/** The API source the soak reads, answered by the engine's fake API. */
/**
 * A fake agent line that calls run_code: it finds the builds tool by words, calls it and returns
 * how many builds failed. The tool's server id differs per project, so the code looks it up.
 */
export const CODE_RUN_LINE = `tool: run_code ${JSON.stringify({
  code: "const [hit] = await strukt.search('list builds'); const [ns, t] = hit.path.split('.'); const r = await globalThis[ns][t]({ limit: 10 }); console.log(r.builds.length, 'builds'); return r.builds.filter((b) => b.state === 'failed').length;",
})}`;
export const API_SOURCE = { id: 'soak-api', url: 'https://api.soak.test/v1/builds' } as const;

const dashboard = (id: string, title: string, server: string, api = false) => ({
  version: 1,
  id,
  title,
  refresh: '1m',
  sources: {
    builds: api
      ? { server, tool: 'fetch', read: { from: 'structured', path: '$.builds' } }
      : {
          server,
          tool: 'list_builds',
          args: { limit: 20 },
          read: { from: 'text-json', path: '$.builds[*]' },
          link: 'url',
        },
  },
  widgets: [
    {
      id: 'failed',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'builds', filter: { state: 'failed' }, reduce: 'count' },
      props: { label: 'Failed builds' },
    },
    {
      id: 'running',
      type: 'stat',
      x: 3,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'builds', filter: { state: 'running' }, reduce: 'count' },
      props: { label: 'Running builds' },
    },
    {
      id: 'latest',
      type: 'table',
      x: 0,
      y: 1,
      w: 12,
      h: 3,
      data: { source: 'builds' },
      props: {
        label: 'Latest builds',
        columns: [
          { field: 'title', label: 'Build' },
          { field: 'state', label: 'State' },
          { field: 'minutes', label: 'Minutes' },
        ],
      },
    },
  ],
});

export async function createFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const nProjects = options.projects ?? 2;
  const nSpaces = options.spaces ?? 4;
  const nFiles = options.files ?? 12;
  const every = options.runEverySeconds ?? 1;
  // Short and real (no /var → /private/var symlink): the socket path has a length limit.
  const home = realpathSync(mkdtempSync('/tmp/sk-'));
  const env = fixtureEnv(home);
  // Your editor look is set up already: the engine doesn't reach Open VSX for a theme.
  mkdirSync(path.join(home, 'editor', 'user'), { recursive: true });
  writeFileSync(path.join(home, 'editor', 'user', '.default-look'), '');
  writeFileSync(
    path.join(home, 'editor', 'user', 'settings.json'),
    `${JSON.stringify({ 'workbench.colorTheme': 'Default Dark Modern' }, null, 2)}\n`,
  );

  const client = await startEngine(home, env);
  const api = client.api;
  const projects: Fixture['projects'] = [];
  for (let p = 0; p < nProjects; p++) {
    const name = `soak-${p + 1}`;
    const repo = path.join(home, 'code', name);
    mkdirSync(repo, { recursive: true });
    for (let i = 1; i <= nFiles; i++) writeFileSync(path.join(repo, fileName(i)), source(i, options.lines));
    writeFileSync(path.join(repo, 'README.md'), `# ${name}\n\nA repo for Strukt's soak run.\n`);
    // The project's own MCP server and dashboard, as a repo would commit them.
    mkdirSync(path.join(repo, '.strukt', 'dashboards'), { recursive: true });
    writeFileSync(
      path.join(repo, '.strukt', 'mcp.json'),
      `${JSON.stringify({ version: 1, servers: { builds: { command: process.execPath, args: [fakeMcp] } } }, null, 2)}\n`,
    );
    writeFileSync(
      path.join(repo, '.strukt', 'dashboards', 'builds.json'),
      `${JSON.stringify(dashboard('builds', 'Builds', 'builds'), null, 2)}\n`,
    );
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    const added = (await api.projects.add.mutate({ repoPath: repo })) as unknown as
      { id: string; name: string }[] | { projects: { id: string; name: string }[] };
    const project = (Array.isArray(added) ? added : added.projects)[0]!;
    if (every > 0)
      await api.projects.update.mutate({
        projectId: project.id,
        commands: {
          run: `while true; do echo "tick $(date +%s) on port $PORT"; sleep ${every}; done`,
        },
      });
    // Confirmed as the window does it: with the hash of the entry it showed.
    const shown = (await api.mcp.forProject.query({ projectId: project.id })).pending.find(
      (p) => p.key === 'builds',
    );
    if (!shown) throw new Error("The repo's MCP server isn't waiting for a confirm.");
    await api.mcp.confirmFromRepo.mutate({
      projectId: project.id,
      key: 'builds',
      hash: shown.hash,
      confirmed: true,
    });
    await api.dashboards.approve.mutate({ projectId: project.id, dashboardId: 'builds' });
    projects.push({ id: project.id, name: project.name, repo });
  }

  // An app-wide server and a Home dashboard on it.
  await api.mcp.add.mutate({
    displayName: 'Builds',
    id: 'app-builds',
    config: { transport: 'stdio', command: process.execPath, args: [fakeMcp, APP_SERVER_MARKER] },
    confirmed: true,
  });
  // An API source for the whole app, read by a second Home dashboard.
  await api.mcp.add.mutate({
    displayName: 'Soak API',
    id: API_SOURCE.id,
    config: { transport: 'api', url: API_SOURCE.url },
    confirmed: true,
  });
  mkdirSync(path.join(home, 'dashboards'), { recursive: true });
  writeFileSync(
    path.join(home, 'dashboards', 'home-builds.json'),
    JSON.stringify(dashboard('home-builds', 'All builds', 'app-builds')),
  );
  writeFileSync(
    path.join(home, 'dashboards', 'home-api.json'),
    JSON.stringify(dashboard('home-api', 'Builds from the API', API_SOURCE.id, true)),
  );
  await api.dashboards.approve.mutate({ projectId: null, dashboardId: 'home-builds' });
  await api.dashboards.approve.mutate({ projectId: null, dashboardId: 'home-api' });
  await api.setup.finish.mutate();
  // Code mode everywhere (ADR 0061): agent and Home turns call run_code on the builds servers.
  await api.settings.set.mutate({ key: 'ai.codeMode', value: 'all' });
  // The engine's own diagnostics, read with `strukt diagnostics summary` during and after a run.
  await api.settings.set.mutate({ key: 'diagnostics.record', value: true });
  // A space asks before any outside MCP tool. Nobody answers cards in a soak, so the builds
  // listing its code runs call is allowed for good in each project, as you would after the first card.
  // Both servers: while the app-wide one is down (the soak's failure window), the code finds the
  // project's own builds server instead, and would otherwise wait on a card nobody answers.
  await api.settings.set.mutate({
    key: 'policy.alwaysAllow',
    value: Object.fromEntries(
      projects.map((p) => [p.id, ['mcp__app-builds__list_builds', 'mcp__builds__list_builds']]),
    ),
  });

  const spaces: FixtureSpace[] = [];
  for (let s = 0; s < nSpaces; s++) {
    const project = projects[s % projects.length]!;
    const created = await api.spaces.create.mutate({
      projectId: project.id,
      title: `Soak space ${s + 1}`,
      start: 'blank',
    });
    spaces.push({ id: created.id, title: created.title, projectId: project.id, folder: '' });
  }
  // Their folders are set up in the background.
  const deadline = Date.now() + 120_000;
  for (const space of spaces) {
    for (;;) {
      const got = (await api.spaces.list.query({})) as unknown as {
        id: string;
        worktreePath: string | null;
        status: string;
      }[];
      const row = got.find((x) => x.id === space.id);
      if (row?.worktreePath && existsSync(row.worktreePath) && row.status !== 'setting_up') {
        space.folder = row.worktreePath;
        break;
      }
      if (Date.now() > deadline) throw new Error(`${space.title} wasn't set up in time.`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  const fixture: Fixture = {
    home,
    env,
    client,
    projects,
    spaces,
    async reconnect() {
      await fixture.client.close().catch(() => undefined);
      const connection = await connectDaemon(struktPaths(home), 10_000);
      if (!connection) throw new Error('The engine is not running.');
      fixture.client = connection.client;
      return connection.client;
    },
    async stopEngine() {
      await fixture.client.close().catch(() => undefined);
      await stopDaemon(struktPaths(home), 30_000);
    },
    async dispose({ keep } = {}) {
      await fixture.client.close().catch(() => undefined);
      await stopDaemon(struktPaths(home), 30_000).catch(() => false);
      if (!keep) rmSync(home, { recursive: true, force: true });
    },
  };
  return fixture;
}

/** Writes a small change into a space's folder, as an agent would. */
export function touchSpace(space: FixtureSpace, n: number): void {
  const file = path.join(space.folder, 'NOTES.md');
  writeFileSync(file, `# Notes\n\nSoak change ${n} at ${new Date().toISOString()}\n`);
}
