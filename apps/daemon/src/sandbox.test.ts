import type { Space } from '@strukt/db';
import { CLAUDE_AGENT_STATE, initBash, sandboxAvailable } from '@strukt/policy';
import { SAMPLE_AGENT_STATE } from '@strukt/providers/testing';
import { execFileSync } from 'node:child_process';
import { createLocalCi } from '@strukt/verify';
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
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { agentSessionSetup, checksSandbox, prepareSpaceClaudeFolder, spaceGuard } from './sandbox';

const space = { id: 'spc_1', worktreePath: '/w/spaces/feat-x', branch: 'feat-x' } as Space;

describe('agent sandbox setup', () => {
  it('builds a profile per space that denies Strukt data and keeps the space writable', () => {
    const setup = agentSessionSetup({ struktHome: '/h/strukt', home: '/Users/me', enabled: true, env: {} });
    const profile = setup!(space, 'work').sandbox!.profile;
    expect(profile).toContain('(subpath "/w/spaces/feat-x")');
    expect(profile).toMatch(/deny file-read\* file-write\*.*\/h\/strukt/);
    expect(profile).toContain('/Users/me/.aws');
    expect(profile).toContain('/Users/me/.claude');
  });

  it('starts review sessions without looking up a space for their review id', () => {
    const lookups: string[] = [];
    const setup = agentSessionSetup({
      struktHome: '/h/strukt',
      home: '/Users/me',
      enabled: true,
      env: {},
      referenceCopies: (id) => {
        if (!id.startsWith('spc_')) throw new Error(`No space with id ${id}`);
        lookups.push(id);
        return ['/w/refs/api'];
      },
    });
    const review = { id: 'crv_1', worktreePath: '/w/reviews/crv_1', branch: 'pr-1' } as Space;
    for (const purpose of ['review', 'review_tests'] as const) {
      const profile = setup!(review, purpose).sandbox!.profile;
      expect(profile).toContain('(subpath "/w/reviews/crv_1")');
      expect(profile).not.toContain('/w/refs/api');
    }
    expect(lookups).toEqual([]);
    expect(setup!(space, 'work').sandbox!.profile).toContain('/w/refs/api');
    expect(lookups).toEqual(['spc_1']);
  });

  it("protects the session's agent state: Claude's by default, another agent's from its manifest", () => {
    const setup = agentSessionSetup({
      struktHome: '/h/strukt',
      home: '/Users/me',
      enabled: true,
      env: { SAMPLE_AGENT_HOME: '/Volumes/a/sample' },
    });
    const sample = setup!(space, 'work', { id: 'sample-agent', agentState: SAMPLE_AGENT_STATE }).sandbox!
      .profile;
    expect(sample).toContain('(subpath "/Volumes/a/sample")');
    expect(sample).toContain('(deny file-write* (subpath "/Volumes/a/sample/config.toml")');
    expect(sample).not.toContain('/Users/me/.claude"');
    const claude = setup!(space, 'work', { id: 'claude', agentState: CLAUDE_AGENT_STATE }).sandbox!.profile;
    expect(claude).toBe(setup!(space, 'work').sandbox!.profile);
  });

  it("gives sessions Strukt's tool caches with their sandbox, never your own", () => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-caches-')));
    try {
      const caches = path.join(base, 'caches');
      const setup = agentSessionSetup({
        struktHome: '/h/strukt',
        home: path.join(base, 'home'),
        enabled: true,
        env: {},
        toolCaches: caches,
      });
      const sandbox = setup!(space, 'work').sandbox!;
      expect(sandbox.env).toMatchObject({
        npm_config_cache: `${caches}/npm`,
        npm_config_userconfig: `${caches}/config/npmrc`,
        GOCACHE: `${caches}/go/build`,
      });
      expect(sandbox.profile).toContain(`(allow file-write* (subpath "${caches}"))`);
      expect(sandbox.profile).toContain(`(deny file-write* (subpath "${caches}/config"))`);
      expect(sandbox.profile).toContain(`${base}/home/.npmrc`);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("starts agents' shells from your terminal's variables, without its secrets", () => {
    const shell = {
      PATH: '/Users/me/.nvm/versions/node/v26/bin:/usr/bin',
      LANG: 'en_US.UTF-8',
      NVM_DIR: '/Users/me/.nvm',
      GITHUB_TOKEN: 'ghp_' + 'x'.repeat(36),
      DATABASE_URL: 'postgres://me:hunter2@db/app',
      SSH_AUTH_SOCK: '/Users/me/Library/Group Containers/x/agent.sock',
      STRUKT_SPACE_ID: 'spc_other',
      PWD: '/Users/me',
    };
    const setup = agentSessionSetup({
      struktHome: '/h/strukt',
      home: '/Users/me',
      enabled: true,
      env: { SSH_AUTH_SOCK: '/private/var/run/com.apple.launchd.abc/Listeners' },
      shellEnv: () => shell,
    });
    const sandbox = setup!(space, 'work').sandbox!;
    expect(sandbox.env).toMatchObject({
      LANG: 'en_US.UTF-8',
      NVM_DIR: '/Users/me/.nvm',
      SSH_AUTH_SOCK: shell.SSH_AUTH_SOCK,
      GIT_TERMINAL_PROMPT: '0',
    });
    for (const k of ['GITHUB_TOKEN', 'DATABASE_URL', 'STRUKT_SPACE_ID', 'PWD', 'PATH'])
      expect(sandbox.env).not.toHaveProperty(k);
    // Without a shell answer, the engine's own SSH agent.
    const bare = agentSessionSetup({
      struktHome: '/h/strukt',
      home: '/Users/me',
      enabled: true,
      env: { SSH_AUTH_SOCK: '/private/var/run/com.apple.launchd.abc/Listeners' },
    });
    expect(bare!(space, 'work').sandbox!.env).toMatchObject({
      SSH_AUTH_SOCK: '/private/var/run/com.apple.launchd.abc/Listeners',
    });
    // Checks get your variables too, but no SSH agent.
    const wrap = checksSandbox({
      struktHome: '/h/strukt',
      home: '/Users/me',
      enabled: true,
      shellEnv: () => shell,
    })!;
    const checks = wrap({ cwd: '/w/spaces/feat-x', sha: 'x', commands: [] }, ['/bin/sh']).env!;
    expect(checks).toMatchObject({ LANG: 'en_US.UTF-8' });
    expect(checks).not.toHaveProperty('SSH_AUTH_SOCK');
    expect(checks).not.toHaveProperty('GITHUB_TOKEN');
  });

  it("points turbo's cache into the space for sessions and checks, not the main checkout", () => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-turbo-')));
    try {
      const ws = path.join(base, 'space');
      mkdirSync(ws);
      writeFileSync(path.join(ws, 'turbo.json'), '{ "tasks": {} }');
      const setup = agentSessionSetup({ struktHome: '/h/strukt', home: '/Users/me', enabled: true, env: {} });
      const sandbox = setup!({ ...space, worktreePath: ws }, 'work').sandbox!;
      expect(sandbox.env).toMatchObject({ TURBO_CACHE_DIR: path.join(ws, '.turbo', 'cache') });
      const wrap = checksSandbox({ struktHome: '/h/strukt', home: '/Users/me', enabled: true })!;
      expect(wrap({ cwd: ws, sha: 'x', commands: [] }, ['/bin/sh']).env).toMatchObject({
        TURBO_CACHE_DIR: path.join(ws, '.turbo', 'cache'),
      });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('gives another Claude account’s session its own folder, never another’s or your ~/.claude (D22.3)', () => {
    const setup = agentSessionSetup({
      struktHome: '/h/strukt',
      home: '/Users/me',
      enabled: true,
      env: {},
      claudeMode: () => 'claude_cli',
      claudeAccountsDir: '/h/strukt/agents/claude',
    });
    const work = setup!(space, 'work', { id: 'claude:work' }).sandbox!.profile;
    expect(work).toContain('(allow file-read* file-write* (subpath "/h/strukt/agents/claude/work"))');
    expect(work).not.toContain('/h/strukt/agents/claude/personal');
    expect(work).toMatch(/deny file-read\* file-write\*.*\/Users\/me\/\.claude"/);
    // Its token is in its env: the Keychain stays shut.
    expect(work).toContain('(deny mach-lookup');
    const main = setup!(space, 'work', { id: 'claude' }).sandbox!.profile;
    expect(main).not.toContain('/h/strukt/agents/claude');
  });

  it('gives a main-account session a folder of its own per space, never your ~/.claude.json (ADR 0075)', () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-claude-space-')));
    try {
      const home = path.join(root, 'home');
      const own = path.join(home, '.claude');
      const worktree = path.join(root, 'w', 'feat-x');
      const sessions = path.join('projects', worktree.replace(/[^a-zA-Z0-9]/g, '-'));
      mkdirSync(path.join(own, 'skills', 'tidy'), { recursive: true });
      mkdirSync(path.join(own, sessions), { recursive: true });
      writeFileSync(path.join(own, 'CLAUDE.md'), 'Be brief.');
      writeFileSync(path.join(own, 'skills', 'tidy', 'SKILL.md'), 'tidy');
      writeFileSync(path.join(own, 'settings.json'), '{"hooks":{}}');
      writeFileSync(path.join(own, sessions, 's1.jsonl'), '{}');
      writeFileSync(path.join(home, '.claude.json'), '{"mcpServers":{}}');
      const spaces = path.join(root, 'strukt', 'agents', 'claude-spaces');
      const setup = agentSessionSetup({
        struktHome: path.join(root, 'strukt'),
        home,
        enabled: true,
        env: {},
        claudeMode: () => 'claude_cli',
        claudeSpacesDir: spaces,
      });
      const s = { ...space, worktreePath: worktree } as Space;
      const sandbox = setup!(s, 'work', { id: 'claude' }).sandbox!;
      const folder = path.join(spaces, s.id);
      expect(sandbox.env?.CLAUDE_CONFIG_DIR).toBe(folder);
      expect(sandbox.profile).toContain(`(allow file-read* file-write* (subpath "${folder}"))`);
      expect(sandbox.profile).toMatch(
        new RegExp(`deny file-read\\* file-write\\*.*${own.replace(/[.]/g, '\\.')}"`),
      );
      // Instructions, skills and this worktree's sessions come along. Settings and ~/.claude.json don't.
      expect(readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8')).toBe('Be brief.');
      expect(existsSync(path.join(folder, 'skills', 'tidy', 'SKILL.md'))).toBe(true);
      expect(existsSync(path.join(folder, sessions, 's1.jsonl'))).toBe(true);
      expect(existsSync(path.join(folder, 'settings.json'))).toBe(false);
      expect(existsSync(path.join(folder, '.claude.json'))).toBe(false);
      // A skill you removed is gone at the next start, and nothing goes back to your folder.
      rmSync(path.join(own, 'skills', 'tidy'), { recursive: true });
      writeFileSync(path.join(folder, 'CLAUDE.md'), 'changed by an agent');
      prepareSpaceClaudeFolder(home, folder, worktree);
      expect(existsSync(path.join(folder, 'skills', 'tidy'))).toBe(false);
      expect(readFileSync(path.join(own, 'CLAUDE.md'), 'utf8')).toBe('Be brief.');
      expect(readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8')).toBe('Be brief.');
      // Another account keeps its own folder.
      const other = agentSessionSetup({
        struktHome: '/h/strukt',
        home,
        enabled: true,
        env: {},
        claudeAccountsDir: '/h/a',
        claudeSpacesDir: spaces,
      });
      expect(other!(s, 'work', { id: 'claude:work' }).sandbox!.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the Keychain service shut in every session, and gives reviews no SSH agent', () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'strukt-bin-'));
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    try {
      const setup = agentSessionSetup({
        struktHome: '/h/strukt',
        home: '/Users/me',
        enabled: true,
        env: { PATH: bin, SSH_AUTH_SOCK: '/private/var/run/agent.sock' },
        claudeMode: () => 'claude_cli',
      });
      expect(setup!(space, 'work', { id: 'claude' }).sandbox!.profile).toContain('(deny mach-lookup');
      expect(setup!(space, 'work', { id: 'acp:other' }).sandbox!.profile).toContain('(deny mach-lookup');
      const review = { id: 'crv_1', worktreePath: '/w/reviews/crv_1', branch: 'pr-1' } as Space;
      const r = setup!(review, 'review', { id: 'claude' }).sandbox!;
      expect(r.env).not.toHaveProperty('SSH_AUTH_SOCK');
      expect(r.profile).not.toContain('agent.sock');
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('lets Bedrock read the AWS sign-in it needs', () => {
    const setup = agentSessionSetup({
      struktHome: '/h/strukt',
      home: '/Users/me',
      enabled: true,
      env: { CLAUDE_CODE_USE_BEDROCK: '1' },
    });
    const profile = setup!(space, 'work').sandbox!.profile;
    expect(profile).not.toContain('(subpath "/Users/me/.aws")');
    expect(profile).toContain('(subpath "/Users/me/.ssh")');
  });

  it('can be turned off; the guard stays unless asked', () => {
    const noSandbox = agentSessionSetup({ struktHome: '/h', env: { STRUKT_AGENT_SANDBOX: '0' } });
    expect(noSandbox!(space, 'work')).toEqual({ guard: expect.any(Function) });
    expect(agentSessionSetup({ struktHome: '/h', enabled: false, guard: false })).toBeUndefined();
  });

  it('checks tool calls with the policy guard', async () => {
    await initBash();
    const s = { ...space, base: 'main' } as Space;
    const guard = agentSessionSetup({ struktHome: '/h/strukt', home: '/Users/me', enabled: false })!(
      s,
      'work',
    ).guard!;
    expect(guard({ tool: 'Bash', input: { command: 'git status' }, id: '1' })).toEqual({ decision: 'allow' });
    expect(guard({ tool: 'Bash', input: { command: 'git push' }, id: '2' })).toMatchObject({
      decision: 'deny',
    });
    expect(guard({ tool: 'Bash', input: { command: 'curl https://example.com' }, id: '3' })).toMatchObject({
      decision: 'ask',
    });
    expect(guard({ tool: 'Write', input: { file_path: '/Users/me/.zshrc' }, id: '4' })).toMatchObject({
      decision: 'deny',
    });
    // Questions about old chapters are read-only.
    const ask = agentSessionSetup({ struktHome: '/h/strukt', home: '/Users/me', enabled: false })!(
      s,
      'ask',
    ).guard!;
    expect(ask({ tool: 'Write', input: { file_path: '/w/spaces/feat-x/a.ts' }, id: '5' })).toMatchObject({
      decision: 'deny',
    });
  });
});

describe('checks sandbox (D19.4)', () => {
  it('is off where the agent sandbox is off', () => {
    expect(checksSandbox({ struktHome: '/h', env: { STRUKT_AGENT_SANDBOX: '0' } })).toBeUndefined();
    expect(checksSandbox({ struktHome: '/h', enabled: false })).toBeUndefined();
  });

  it('wraps each check in a profile for its own space', () => {
    const wrap = checksSandbox({ struktHome: '/h/strukt', home: '/Users/me', enabled: true })!;
    const argv = wrap({ cwd: '/w/spaces/feat-x', sha: 'x', commands: [] }, ['/bin/sh', '-c', 'pnpm test']);
    expect(argv.command).toBe('/usr/bin/sandbox-exec');
    expect(argv.args.slice(-3)).toEqual(['/bin/sh', '-c', 'pnpm test']);
    const profile = argv.args[1]!;
    expect(profile).toContain('(subpath "/w/spaces/feat-x")');
    expect(profile).toMatch(/deny file-read\* file-write\*.*\/h\/strukt/);
    expect(profile).toContain('/Users/me/.ssh');
    // Checks keep no agent state of their own.
    expect(profile).not.toContain('(subpath "/Users/me/.claude")');
  });

  it.runIf(sandboxAvailable())(
    "keeps a check from reading secrets or Strukt's data, as it would the agent",
    async () => {
      const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-checks-')));
      try {
        const home = path.join(base, 'home');
        const strukt = path.join(base, 'strukt');
        const space = path.join(base, 'space');
        mkdirSync(path.join(home, '.ssh'), { recursive: true });
        mkdirSync(strukt, { recursive: true });
        mkdirSync(space, { recursive: true });
        writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'PRIVATE KEY');
        writeFileSync(path.join(strukt, 'daemon.json'), '{"token":"t"}');
        const env = {
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@t',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@t',
        };
        const git = (...args: string[]) =>
          execFileSync('git', args, { cwd: space, env: { ...process.env, ...env }, encoding: 'utf8' });
        git('init', '-q', '-b', 'main');
        writeFileSync(path.join(space, 'a.txt'), 'a');
        git('add', '.');
        git('commit', '-qm', 'init');
        const sha = git('rev-parse', 'HEAD').trim();
        const run = createLocalCi({ wrap: checksSandbox({ struktHome: strukt, home, enabled: true })! });
        const stolen = await run({
          cwd: space,
          sha,
          commands: [`cat "${home}/.ssh/id_ed25519" || cat "${strukt}/daemon.json"`],
        });
        expect(stolen.status).toBe('failed');
        expect(stolen.commands[0]!.tail).not.toContain('PRIVATE KEY');
        expect(stolen.commands[0]!.tail).not.toContain('token');
        const fine = await run({ cwd: space, sha, commands: ['cat a.txt && echo ok > "$TMPDIR/strukt-ok"'] });
        expect(fine.status).toBe('passed');
        // With the tool caches: npm's cache is Strukt's folder and writable, its npmrc copy is not.
        const caches = path.join(base, 'caches');
        const cached = createLocalCi({
          wrap: checksSandbox({ struktHome: strukt, home, enabled: true, toolCaches: caches })!,
        });
        const npm = await cached({
          cwd: space,
          sha,
          commands: [`touch "$npm_config_cache/ok" && test "$npm_config_cache" = "${caches}/npm"`],
        });
        expect(npm.status).toBe('passed');
        const npmrc = await cached({ cwd: space, sha, commands: ['touch "$npm_config_userconfig"'] });
        expect(npmrc.status).toBe('failed');
        expect(npmrc.commands[0]!.tail).toContain('Strukt: The sandbox blocked access to');
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );
});

describe('always allow in the guard (R3-99c)', () => {
  beforeAll(initBash);
  const ws = { worktreePath: '/w/spaces/feat-x', branch: 'feat-x', base: 'main' };
  const call = (command: string) => ({ id: 't1', tool: 'Bash', input: { command } });

  it('offers a rule on the card and skips the card once the project allows it', () => {
    let rules: string[] = [];
    const guard = spaceGuard(ws, 'work', {
      struktHome: '/h/strukt',
      home: '/Users/me',
      alwaysAllow: () => rules,
    });
    expect(guard(call('pnpm install'))).toMatchObject({ decision: 'ask', alwaysAllow: 'pnpm install' });
    rules = ['pnpm install'];
    expect(guard(call('pnpm install --frozen-lockfile'))).toEqual({ decision: 'allow' });
  });

  it('review sessions never take or offer one', () => {
    const guard = spaceGuard(ws, 'review_tests', {
      struktHome: '/h/strukt',
      home: '/Users/me',
      alwaysAllow: () => ['pnpm install'],
    });
    const v = guard(call('pnpm install'));
    expect(v.decision).not.toBe('allow');
    expect(v).not.toHaveProperty('alwaysAllow');
  });
});

describe('approval levels in the guard (ADR 0058)', () => {
  beforeAll(initBash);
  const ws = { worktreePath: '/w/spaces/feat-x', branch: 'feat-x', base: 'main' };
  const call = (command: string) => ({ id: 't1', tool: 'Bash', input: { command } });

  it("reads the space's level at each call", () => {
    let level: 'light' | 'medium' | 'full' = 'light';
    const guard = spaceGuard(ws, 'work', {
      struktHome: '/h/strukt',
      home: '/Users/me',
      autonomy: () => level,
    });
    expect(guard(call('pnpm install')).decision).toBe('ask');
    level = 'medium';
    expect(guard(call('pnpm install'))).toEqual({ decision: 'allow' });
    expect(guard(call('rm -rf src')).decision).toBe('ask');
    level = 'full';
    expect(guard(call('rm -rf src'))).toEqual({ decision: 'allow' });
    expect(guard(call('git push')).decision).toBe('deny');
  });

  it('never widens review sessions', () => {
    const guard = spaceGuard(ws, 'review_tests', {
      struktHome: '/h/strukt',
      home: '/Users/me',
      autonomy: () => 'full',
    });
    expect(guard(call('pnpm install')).decision).not.toBe('allow');
  });
});
