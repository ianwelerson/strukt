/**
 * Demo mode reaches no real account (STRUKT_DEMO=1). A demo engine starts with fake `gh` and
 * `claude` programs first on PATH that write down every call, a GitHub token and a Linear key in
 * its environment and `fetch` replaced by one that records. Then it goes through the demo's key
 * flows: setup's checks, Add a project's repo list and clone, Code Review's PRs, a Work refresh, a
 * space's turn and Home. Only the demo's providers answer: no CLI runs and nothing goes out.
 */
import { createDaemonClient, type DaemonClient } from '@strukt/api';
import { memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore } from '@strukt/providers';
import { DEMO_HOST_ID, DEMO_OWNER, DEMO_TRACKER_ID } from '@strukt/providers/testing';
import { createLogger } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';
import { DEMO_FILE } from './providers';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;
let app: DaemonClient | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  await daemon?.stop('asked');
  daemon = undefined;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-dmn-demo-'));
  dirs.push(dir);
  return dir;
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdio: 'pipe' },
  ).toString();

/** A bare repo under `<remotes>/<owner>/<name>.git` with one commit on main, like the seed's. */
function bareRepo(root: string, name: string, description: string): string {
  const work = join(root, 'work', name);
  mkdirSync(work, { recursive: true });
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, 'README.md'), `# ${name}\n`);
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'first');
  const bare = join(root, 'remotes', DEMO_OWNER, `${name}.git`);
  mkdirSync(join(bare, '..'), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  writeFileSync(join(bare, 'description'), `${description}\n`);
  git(work, 'push', '-q', bare, 'main');
  return work;
}

/** `gh` and `claude` that write down how they were called and fail, first on PATH. */
function recordingClis(root: string): { bin: string; calls: () => string[] } {
  const bin = join(root, 'bin');
  const record = join(root, 'cli-calls.log');
  mkdirSync(bin, { recursive: true });
  for (const name of ['gh', 'claude']) {
    const file = join(bin, name);
    writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> '${record}'\necho '{"loggedIn":true}'\nexit 0\n`);
    chmodSync(file, 0o755);
  }
  return {
    bin,
    calls: () => (existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter(Boolean) : []),
  };
}

async function until<T>(what: string, read: () => Promise<T | undefined | null | false>): Promise<T> {
  for (let i = 0; i < 600; i++) {
    const got = await read();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe('demo mode', () => {
  it('reaches no real CLI or network provider through its key flows', { timeout: 60_000 }, async () => {
    const root = temp();
    const home = join(root, 'h');
    const code = join(root, 'code');
    mkdirSync(home, { recursive: true });
    mkdirSync(code, { recursive: true });
    bareRepo(root, 'harbor', 'Prospects, a pipeline board and a public waitlist');
    bareRepo(root, 'harbor-brand', 'Logo, colors and type');
    writeFileSync(join(home, DEMO_FILE), JSON.stringify({ remotes: join(root, 'remotes') }));

    const clis = recordingClis(root);
    vi.stubEnv('STRUKT_DEMO', '1');
    vi.stubEnv('PATH', `${clis.bin}:${process.env.PATH ?? ''}`);
    // Real-looking credentials in the environment must not be picked up.
    vi.stubEnv('GITHUB_TOKEN', 'not-a-real-github-token');
    vi.stubEnv('LINEAR_API_KEY', 'not-a-real-linear-key');
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const fetched: string[] = [];
    vi.stubGlobal('fetch', (input: unknown) => {
      fetched.push(String(input instanceof Request ? input.url : input));
      return Promise.reject(new Error('demo mode must not use the network'));
    });

    const started = await runDaemon({
      home,
      log,
      secrets: memorySecretStore(),
      agentSandbox: false,
      governor: false,
      mcpConnector: memoryConnector({}),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    const api = app.api;

    // Only the demo's tracker and code host are there: no GitHub, no Linear.
    const registry = daemon.core.providers;
    expect(registry.list('code_host').map((m) => m.id)).toEqual([DEMO_HOST_ID]);
    expect(registry.list('tracker').map((m) => m.id)).toEqual([DEMO_TRACKER_ID]);
    expect(registry.get('agent').displayName).toBe('Fake Claude');
    await api.integrations.connect.mutate({ providerId: DEMO_TRACKER_ID, method: 'none' });
    await api.integrations.connect.mutate({ providerId: DEMO_HOST_ID, method: 'none' });

    // Setup's checks and Connect Claude run neither CLI, and no key is checked with a provider.
    const requirements = await api.setup.requirements.query();
    expect(JSON.stringify(requirements)).not.toContain('Signed in as');
    expect((await api.setup.claudeCli.query()).installed).toBe(false);
    await expect(api.setup.saveAiKey.mutate({ key: 'sk-ant-demo-key-that-is-long-enough' })).rejects.toThrow(
      /Demo mode/,
    );
    expect(await api.setup.connectClaude.mutate()).toMatchObject({ status: 'failed' });
    // Other apps' MCP servers are never offered.
    expect(daemon.mcp.importScan()).toMatchObject({ servers: [], looked: [] });

    // Add a project: the demo host's repos, then a clone into the demo's code folder.
    await api.settings.set.mutate({ key: 'setup.codeFolder', value: code });
    const listed = await api.projects.hostRepos.query();
    expect(listed.host).toBe(DEMO_HOST_ID);
    expect(listed.repos.map((r) => `${r.owner}/${r.name}`).sort()).toEqual([
      `${DEMO_OWNER}/harbor`,
      `${DEMO_OWNER}/harbor-brand`,
    ]);
    expect(listed.repos.find((r) => r.name === 'harbor')?.description).toContain('waitlist');
    expect((await api.projects.repoOwners.query()).owners.map((o) => o.login)).toEqual(['you', DEMO_OWNER]);
    const job = await api.projects.clone.mutate({ repo: `${DEMO_OWNER}/harbor` });
    const done = await until('the clone', async () => {
      const j = await api.projects.job.query({ jobId: job.id });
      if (j.state === 'failed') throw new Error(j.error ?? 'clone failed');
      return j.state === 'done' && j;
    });
    const clone = join(code, 'harbor');
    expect(existsSync(join(clone, 'README.md'))).toBe(true);
    expect(done.inspection).toBeTruthy();
    await api.projects.add.mutate({ repoPath: clone });
    const project = daemon.core.projects.list().find((p) => p.name === 'harbor');
    expect(project?.remoteUrl).toContain('/remotes/');
    // Listed again, the cloned repo is marked as here.
    const again = await api.projects.hostRepos.query();
    expect(again.repos.find((r) => r.name === 'harbor')?.localPath).toBeTruthy();
    expect(again.repos.find((r) => r.name === 'harbor-brand')?.localPath).toBeNull();

    // Code Review's PRs and Work come from the demo providers.
    await api.codeReview.sync.mutate({});
    expect((await api.codeReview.list.query({})).items.length).toBeGreaterThan(0);
    await api.work.refresh.mutate({});
    expect(JSON.stringify(await api.work.board.query({}))).toContain('HBR-');

    // A space's turn and Home answer from the scripted agent.
    const space = daemon.core.spaces.create({
      projectId: project!.id,
      title: 'Rate-limit the waitlist endpoint',
      branch: 'b',
      base: 'main',
      worktreePath: clone,
    });
    await api.ai.send.mutate({ spaceId: space.id, text: 'Add the rate limits to POST /waitlist.' });
    await until('the space turn', async () => {
      const t = await api.ai.timeline.query({ spaceId: space.id });
      return t.live.status === 'idle' && t.entries.length > 1 && t;
    });
    await api.home.send.mutate({ text: 'What needs me today?' });
    await until('Home answers', async () =>
      JSON.stringify(await api.home.timeline.query({})).includes('PR #50'),
    );

    // An API source stops before its name is looked up or anything is sent.
    await api.mcp.add.mutate({
      displayName: 'Analytics',
      config: { transport: 'api', url: 'https://api.example.com/v1/stats' },
      confirmed: true,
    });
    await expect(api.mcp.callApi.mutate({ id: 'analytics' })).rejects.toThrow();
    expect(daemon.mcp.list().find((m) => m.id === 'analytics')?.error).toBe('Demo mode calls no real API.');

    expect(clis.calls()).toEqual([]);
    expect(fetched).toEqual([]);
  });
});
