import { openDatabase, type Database } from '@strukt/db';
import { KeychainError, memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { SETTINGS_CATALOG } from '@strukt/shared';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from './index';
import { promptAdditions, SETTING_KEYS, SettingsSchema } from './settings';
import { findRepos, type Exec } from './setup';

let database: Database;
let core: Core;
beforeEach(() => {
  database = openDatabase({ file: ':memory:' });
  core = createCore(database);
});
afterEach(() => database.close());

describe('settings catalog', () => {
  it('shows only real settings, each once, with controls that fit their values', () => {
    const keys = SETTINGS_CATALOG.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of SETTINGS_CATALOG) {
      expect(SETTING_KEYS, e.key).toContain(e.key);
      const value = SettingsSchema.parse({})[e.key as keyof ReturnType<typeof SettingsSchema.parse>];
      if (e.control.kind === 'toggle') expect(typeof value, e.key).toBe('boolean');
      if (e.control.kind === 'number') expect(typeof value, e.key).toBe('number');
      if (e.control.kind === 'segmented' || e.control.kind === 'select')
        expect(
          e.control.options.map((o) => o.value),
          e.key,
        ).toContain(value);
    }
  });
});

describe('layered settings', () => {
  it('says where each value comes from and moves values up', () => {
    const p = core.projects.create({ repoPath: '/code/web', name: 'web' });
    const space = core.spaces.create({ projectId: p.id, title: 'Pricing', branch: 'b', base: 'main' });
    core.settings.set({ key: 'prs.oneCommit', value: false });
    core.settings.set({ key: 'ai.effort', value: 'max', scope: { scope: 'project', id: p.id } });
    core.settings.set({ key: 'spaces.defaultMode', value: 'ai', scope: { scope: 'space', id: space.id } });
    const of = (key: string) => core.settings.explain({ spaceId: space.id }).find((e) => e.key === key)!;
    expect(of('prs.oneCommit')).toMatchObject({ value: false, source: 'app', app: false });
    expect(of('ai.effort')).toMatchObject({ value: 'max', source: 'project', project: 'max' });
    expect(of('spaces.defaultMode')).toMatchObject({ value: 'ai', source: 'space' });
    expect(of('prs.evidence')).toMatchObject({ value: true, source: 'default' });

    // A space's value up to its project: the project now has it and the space follows.
    expect(
      core.settings.promote({
        key: 'spaces.defaultMode',
        from: { scope: 'space', id: space.id },
        to: 'project',
      }),
    ).toMatchObject({ value: 'ai', source: 'project' });
    // A project's value up to the app.
    core.settings.promote({ key: 'ai.effort', from: { scope: 'project', id: p.id }, to: 'app' });
    expect(of('ai.effort')).toMatchObject({ value: 'max', source: 'app' });
    expect(() =>
      core.settings.promote({ key: 'ai.effort', from: { scope: 'project', id: p.id }, to: 'app' }),
    ).toThrow(/isn't set/);
    // Clearing the project's value brings back the app's (here, the default).
    core.settings.unset({ key: 'spaces.defaultMode', scope: { scope: 'project', id: p.id } });
    expect(of('spaces.defaultMode')).toMatchObject({ value: 'editor', source: 'default' });
  });

  it('adds your prompts after the built-in instructions without lifting limits', () => {
    const base = SettingsSchema.parse({});
    expect(promptAdditions(base)).toBe('');
    const text = promptAdditions({
      ...base,
      'prompts.pr': 'Link the design.',
      'ai.about': 'A pricing site.',
      'ai.planFirst': true,
    });
    expect(text).toMatch(/never override the hard limits/);
    expect(text).toMatch(/About the project: A pricing site\./);
    expect(text).toMatch(/When you write the pull request:\nLink the design\./);
    expect(text).toMatch(/Plan first/);
  });
});

describe('setup', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('checks requirements with read-only commands only', async () => {
    const ran: string[] = [];
    const exec: Exec = async (file, args) => {
      ran.push([file, ...args].join(' '));
      if (file === 'git') return 'git version 2.47.1 (Apple Git-154)';
      if (file === 'gh' && args[0] === '--version') return 'gh version 2.80.0';
      if (file === 'gh') return 'octo\n';
      if (file === 'xcode-select') throw new Error('not installed');
      if (file === 'npx') return '10.9.2\n';
      if (file === 'uvx' || file === 'docker') throw new Error('ENOENT');
      return '';
    };
    const c = createCore(database, { setup: { exec, freeBytes: () => 5 * 1024 ** 3 } });
    const list = await c.setup.requirements();
    expect(ran).toEqual([
      'git --version',
      'xcode-select -p',
      'gh --version',
      'gh api user --hostname github.com --jq .login',
      'npx --version',
      'uvx --version',
      'docker --version',
    ]);
    // The programs MCP servers run with, from the same list the MCP host names on a failure.
    expect(list.find((r) => r.id === 'npx')).toMatchObject({ label: 'npx 10.9.2', state: 'ok' });
    expect(list.find((r) => r.id === 'uvx')).toMatchObject({
      state: 'warn',
      required: false,
      fix: 'Run brew install uv in a terminal.',
    });
    expect(list.find((r) => r.id === 'docker')?.state).toBe('warn');
    expect(list.find((r) => r.id === 'git')).toMatchObject({ label: 'git 2.47', state: 'ok' });
    expect(list.find((r) => r.id === 'xcode')).toMatchObject({
      state: 'missing',
      fix: expect.stringMatching(/xcode-select --install/),
    });
    expect(list.find((r) => r.id === 'gh')?.detail).toMatch(/octo/);
    expect(list.find((r) => r.id === 'disk')).toMatchObject({ state: 'warn', detail: '5 GB free' });
  });

  it('asks GitHub who the GitHub CLI is signed in as, on the configured host', async () => {
    const ran: string[] = [];
    let online = true;
    const exec: Exec = async (file, args) => {
      ran.push([file, ...args].join(' '));
      if (file !== 'gh') return 'git version 2.47.1';
      if (args[0] === 'api' && !online) throw new Error('could not connect');
      if (args[0] === 'api') return 'octo\n';
      return 'gho_token\n';
    };
    const c = createCore(database, { setup: { exec, githubHost: 'git.acme.dev' } });
    expect((await c.setup.requirements()).find((r) => r.id === 'gh')?.detail).toBe(
      'Signed in as octo. Strukt can reuse this login.',
    );
    expect(ran).toContain('gh api user --hostname git.acme.dev --jq .login');
    // Offline: a saved login still counts, without a name.
    online = false;
    expect((await c.setup.requirements()).find((r) => r.id === 'gh')).toMatchObject({
      state: 'ok',
      detail: 'Signed in. Strukt can reuse this login.',
    });
    expect(ran).toContain('gh auth token --hostname git.acme.dev');
  });

  it('tells a missing GitHub CLI from one that is not signed in, with a fix for each', async () => {
    const signedOut: Exec = async (file, args) => {
      if (file === 'gh' && args[0] !== '--version') throw new Error('not logged in');
      return 'git version 2.47.1';
    };
    const missing: Exec = async (file) => {
      if (file === 'gh') throw new Error('ENOENT');
      return 'git version 2.47.1';
    };
    const out = await createCore(database, { setup: { exec: signedOut } }).setup.requirements();
    expect(out.find((r) => r.id === 'gh')).toMatchObject({ state: 'warn', action: 'gh-auth-login' });
    const none = await createCore(database, { setup: { exec: missing } }).setup.requirements();
    expect(none.find((r) => r.id === 'gh')).toMatchObject({ state: 'warn', action: 'gh-install' });
  });

  it('uses the Claude CLI login only when it is signed in, and never reads its credentials', async () => {
    const ran: string[] = [];
    let signedIn = false;
    const exec: Exec = async (file, args) => {
      ran.push([file, ...args].join(' '));
      if (file !== 'claude') return '';
      const json = JSON.stringify({ loggedIn: signedIn, authMethod: 'claude.ai', subscriptionType: 'max' });
      if (!signedIn) throw Object.assign(new Error('exit 1'), { stdout: json });
      return json;
    };
    const c = createCore(database, { setup: { exec } });
    await expect(c.setup.useClaudeCli()).rejects.toThrow(/isn’t signed in/);
    expect(c.settings.get()['ai.claudeAuth']).toBe('api_key');
    signedIn = true;
    expect(await c.setup.useClaudeCli()).toMatchObject({ loggedIn: true, plan: 'max' });
    expect(c.settings.get()['ai.claudeAuth']).toBe('claude_cli');
    expect(ran.every((r) => !r.startsWith('claude') || r === 'claude auth status --json')).toBe(true);
    const missing = createCore(database, {
      setup: {
        exec: async (file) => {
          if (file === 'claude') throw new Error('ENOENT');
          return '';
        },
      },
    });
    expect(await missing.setup.claudeCli()).toMatchObject({ installed: false, loggedIn: false });
  });

  it('finds repos in your code folder and one level down', () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-code-'));
    dirs.push(root);
    for (const p of ['web/.git', 'team/api/.git', 'notes', '.hidden/.git'])
      mkdirSync(join(root, p), { recursive: true });
    expect(findRepos(root).map((r) => r.name)).toEqual(['api', 'web']);
    expect(core.setup.findRepos({ folder: root }).repos).toHaveLength(2);
    expect(core.setup.state()).toMatchObject({ done: false, codeFolder: root });
    core.setup.finish();
    expect(core.setup.state().done).toBe(true);
  });

  it('looks for repos in every project folder, says which folder each is in, and keeps the list clean', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-code-')));
    dirs.push(root);
    for (const p of ['code/web/.git', 'work/api/.git', 'work/team/cli/.git', 'both/web/.git'])
      mkdirSync(join(root, p), { recursive: true });
    const code = join(root, 'code');
    const work = join(root, 'work');
    core.setup.findRepos({ folder: code });
    // An empty list: only the code folder.
    expect(core.setup.codeRepos()).toEqual({
      folder: code,
      folders: [code],
      repos: [{ name: 'web', path: join(code, 'web'), folder: code }],
    });

    expect(core.setup.addProjectFolder({ folder: `${work}/` }).repos.map((r) => r.name)).toEqual([
      'api',
      'cli',
    ]);
    // The same folder again, or the code folder, changes nothing.
    core.setup.addProjectFolder({ folder: work });
    core.setup.addProjectFolder({ folder: code });
    expect(core.settings.get()['setup.projectFolders']).toEqual([work]);
    expect(core.setup.state()).toMatchObject({ codeFolder: code, projectFolders: [work] });
    const { folders, repos } = core.setup.codeRepos();
    expect(folders).toEqual([code, work]);
    expect(repos.map((r) => [r.name, r.folder])).toEqual([
      ['web', code],
      ['api', work],
      ['cli', work],
    ]);

    // A folder that isn't there can't be added; one that went away is skipped and says why.
    expect(() => core.setup.addProjectFolder({ folder: join(root, 'nope') })).toThrow("doesn't exist");
    expect(() => core.setup.addProjectFolder({ folder: 'relative/path' })).toThrow('full folder path');
    const gone = join(root, 'gone');
    mkdirSync(gone);
    core.setup.addProjectFolder({ folder: gone });
    rmSync(gone, { recursive: true });
    expect(core.setup.projectFolders()).toEqual([
      { path: code, default: true, problem: null },
      { path: work, default: false, problem: null },
      { path: gone, default: false, problem: `${gone} doesn't exist.` },
    ]);
    expect(core.setup.codeRepos().repos).toHaveLength(3);

    // The default folder can't be removed; the others can, and nothing in them changes.
    expect(() => core.setup.removeProjectFolder({ folder: code })).toThrow('Choose another default first');
    expect(core.setup.removeProjectFolder({ folder: gone }).folders).toEqual([code, work]);
    // Choosing a listed folder as the default takes it off the other list.
    core.setup.findRepos({ folder: work });
    expect(core.setup.state()).toMatchObject({ codeFolder: work, projectFolders: [] });
    expect(readdirSync(work).sort()).toEqual(['api', 'team']);

    // The schema refuses a list with a folder twice or a relative path.
    expect(() => core.settings.set({ key: 'setup.projectFolders', value: [work, work] })).toThrow();
    expect(() => core.settings.set({ key: 'setup.projectFolders', value: ['code'] })).toThrow();
  });

  it('also finds the repos next to the projects you added', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-code-')));
    dirs.push(root);
    for (const p of ['elsewhere/app/.git', 'elsewhere/lib/.git', 'elsewhere/deep/x/.git'])
      mkdirSync(join(root, p), { recursive: true });
    writeFileSync(join(root, 'elsewhere', 'notes.txt'), '');
    const near = join(root, 'elsewhere');
    // One level only, and never the parent of a folder already looked in.
    expect(core.setup.codeRepos([join(near, 'app')]).repos).toEqual([
      { name: 'app', path: join(near, 'app'), folder: near },
      { name: 'lib', path: join(near, 'lib'), folder: near },
    ]);
    core.setup.findRepos({ folder: near });
    expect(core.setup.codeRepos([join(near, 'app')]).repos.map((r) => r.name)).toEqual(['app', 'lib', 'x']);
  });

  it('says when macOS keeps Strukt out of the code folder instead of finding nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-code-'));
    dirs.push(root);
    mkdirSync(join(root, 'Documents'));
    const denied = Object.assign(new Error('EPERM: operation not permitted, scandir'), { code: 'EPERM' });
    const read = (blocked: string) => (dir: string) => {
      if (dir.endsWith(blocked)) throw denied;
      return readdirSync(dir, { withFileTypes: true });
    };
    // The folder itself is blocked by Privacy & Security.
    expect(() => findRepos(root, 50, read(root))).toThrow(/System Settings › Privacy & Security/);
    // A folder in it is blocked and nothing else was found.
    expect(() => findRepos(root, 50, read('Documents'))).toThrow(/keeps Strukt out of .*Documents/);
    // Repos found elsewhere still come back.
    mkdirSync(join(root, 'web/.git'), { recursive: true });
    expect(findRepos(root, 50, read('Documents')).map((r) => r.name)).toEqual(['web']);
  });

  it('saves the API key to the Keychain only after the provider accepts it', async () => {
    const secrets = memorySecretStore();
    let checks = 0;
    const c = createCore(database, {
      secrets,
      setup: {
        checkAiKey: async (key) => {
          checks++;
          return key.endsWith('good')
            ? { ok: true, models: ['claude-opus-5-5', 'claude-haiku-5-5', 'other'] }
            : { ok: false, models: [], reason: 'Anthropic says this key is not valid.' };
        },
      },
    });
    await expect(c.setup.saveAiKey({ key: 'sk-ant-api03-xxxxxxxxxxxxbad' })).rejects.toThrow(/not valid/);
    expect(await secrets.get('anthropic.apiKey')).toBeUndefined();
    await expect(c.setup.saveAiKey({ key: 'not a key at all xxxxxxxx' })).rejects.toThrow(/no spaces/);
    expect(checks).toBe(1);
    expect(await c.setup.saveAiKey({ key: 'sk-ant-api03-xxxxxxxxxxxxgood' })).toEqual({
      saved: true,
      checked: true,
      models: ['claude-opus-5-5', 'claude-haiku-5-5'],
    });
    expect(await secrets.get('anthropic.apiKey')).toBe('sk-ant-api03-xxxxxxxxxxxxgood');
    expect((await c.setup.requirements()).find((r) => r.id === 'ai')?.state).toBe('ok');
  });

  it('saves a key it couldn’t check (offline, Anthropic busy) and says so, in any key format', async () => {
    const secrets = memorySecretStore();
    const c = createCore(database, {
      secrets,
      setup: { checkAiKey: async () => ({ ok: true, models: [], unchecked: true }) },
    });
    expect(await c.setup.saveAiKey({ key: 'new-format-key-0123456789abcdef' })).toEqual({
      saved: true,
      checked: false,
      models: [],
    });
    expect(await secrets.get('anthropic.apiKey')).toBe('new-format-key-0123456789abcdef');
  });

  it('lets you use a Claude CLI whose auth status it can’t read', async () => {
    const c = createCore(database, {
      setup: {
        exec: async (file, args) => {
          if (file !== 'claude') return '';
          if (args[0] === '--version') return '9.0.0 (Claude Code)';
          throw Object.assign(new Error('unknown option --json'), { stdout: '' });
        },
      },
    });
    expect(await c.setup.claudeCli()).toMatchObject({ installed: true, unknown: true });
    expect(await c.setup.useClaudeCli()).toMatchObject({ unknown: true });
    expect(c.settings.get()['ai.claudeAuth']).toBe('claude_cli');
  });

  const withAgent = () =>
    new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'api_key', tested: true },
      createFakeProvider({ id: 'claude', displayName: 'Claude' }),
    );

  it('counts a Claude CLI whose sign-in it can’t read as ready, in setup and in Connections', async () => {
    const c = createCore(database, {
      providers: withAgent(),
      secrets: memorySecretStore(),
      setup: {
        exec: async (file, args) => {
          if (file !== 'claude') return '';
          if (args[0] === '--version') return '9.0.0 (Claude Code)';
          return 'not json at all';
        },
      },
    });
    c.settings.set({ key: 'ai.claudeAuth', value: 'claude_cli' });
    const ai = (await c.setup.requirements()).find((r) => r.id === 'ai');
    expect(ai).toMatchObject({ state: 'ok', detail: expect.stringMatching(/couldn’t be read/) });
    const agent = (await c.integrations.listChecked()).find((i) => i.kind === 'agent');
    expect(agent?.state).toBe('connected');
  });

  it('settles a CLI sign-in auth status can’t read with the account probe, in setup and Connections', async () => {
    const exec: Exec = async (file, args) => {
      if (file !== 'claude') return '';
      if (args[0] === '--version') return '9.0.0 (Claude Code)';
      return 'not json at all';
    };
    const account = (signedIn: boolean) => ({
      signedIn,
      source: signedIn ? 'claude.ai' : null,
      plan: signedIn ? 'max' : null,
      models: [],
      windows: [],
    });
    let probe: ReturnType<typeof account> | null = account(true);
    let probes = 0;
    const c = createCore(database, {
      providers: withAgent(),
      secrets: memorySecretStore(),
      setup: {
        exec,
        claudeAccount: async () => {
          probes++;
          return probe;
        },
      },
    });
    // With an API key in use, the probe says nothing about the CLI and isn't asked.
    expect(await c.setup.claudeCli()).toMatchObject({ unknown: true });
    expect(probes).toBe(0);
    c.settings.set({ key: 'ai.claudeAuth', value: 'claude_cli' });
    const signedIn = await c.setup.claudeCli();
    expect(signedIn).toEqual({ installed: true, loggedIn: true, method: 'claude.ai', plan: 'max' });
    const ai = (await c.setup.requirements()).find((r) => r.id === 'ai');
    expect(ai?.detail).toMatch(/Claude CLI login \(max\)/);
    expect(ai?.detail).not.toMatch(/couldn’t be read/);
    let agent = (await c.integrations.listChecked()).find((i) => i.kind === 'agent');
    expect(agent).toMatchObject({ state: 'connected', method: 'claude_cli', account: 'Claude Max' });
    // Signed out, for sure: not connected, and setup says so.
    probe = account(false);
    expect(await c.setup.claudeCli()).toEqual({ installed: true, loggedIn: false, method: null, plan: null });
    agent = (await c.integrations.listChecked()).find((i) => i.kind === 'agent');
    expect(agent).toMatchObject({ state: 'not_connected', method: 'claude_cli', account: null });
    // A probe that can't run changes nothing: still unknown, still usable.
    probe = null;
    expect(await c.setup.claudeCli()).toMatchObject({ installed: true, unknown: true });
  });

  it('fills in the plan auth status left out, and never probes a CLI that isn’t installed', async () => {
    let probes = 0;
    const claudeAccount = async () => {
      probes++;
      return { signedIn: true, source: 'claude.ai', plan: 'pro', models: [], windows: [] };
    };
    const c = createCore(database, {
      setup: {
        exec: async (file) => (file === 'claude' ? '{"loggedIn":true,"authMethod":"claude.ai"}' : ''),
        claudeAccount,
      },
    });
    c.settings.set({ key: 'ai.claudeAuth', value: 'claude_cli' });
    expect(await c.setup.claudeCli()).toMatchObject({ loggedIn: true, plan: 'pro' });
    const missing = createCore(database, {
      setup: {
        exec: async (file) => {
          if (file === 'claude') throw new Error('ENOENT');
          return '';
        },
        claudeAccount,
      },
    });
    probes = 0;
    expect(await missing.setup.claudeCli()).toMatchObject({ installed: false });
    expect(probes).toBe(0);
  });

  it('says the Keychain is locked instead of asking for a key it can’t read', async () => {
    const store = memorySecretStore();
    const secrets = {
      ...store,
      get: async () => Promise.reject(new KeychainError('locked', 'Your Keychain is locked.')),
    };
    const c = createCore(database, { providers: withAgent(), secrets, setup: { exec: async () => '' } });
    const ai = (await c.setup.requirements()).find((r) => r.id === 'ai');
    expect(ai).toMatchObject({
      state: 'missing',
      detail: 'Your Keychain is locked.',
      fix: expect.stringMatching(/Unlock your Keychain/),
    });
    // Settings › Connections says why, rather than "not connected".
    const agent = (await c.integrations.listChecked()).find((i) => i.kind === 'agent');
    expect(agent).toMatchObject({ state: 'error', error: 'Your Keychain is locked.' });
  });

  it('pausing everything pauses the queue', async () => {
    expect(await core.pauseAll()).toEqual({ interrupted: 0 });
    expect(core.settings.get()['queue.paused']).toBe(true);
  });
});
