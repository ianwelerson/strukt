import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CLAUDE_STATE_PROTECTED,
  gitDirsOf,
  sandboxAvailable,
  sandboxedCommand,
  sandboxProfile,
} from '../src/sandbox';

describe('sandboxProfile (text)', () => {
  it('refuses paths it cannot quote safely', () => {
    expect(() => sandboxProfile({ spaceRoot: '/a"b', struktHome: '/s', home: '/h' })).toThrow(/quotes/);
    expect(() =>
      sandboxProfile({
        spaceRoot: '/a',
        struktHome: '/s',
        home: '/h',
        git: { commonDir: '/r/.git', branch: 'x"y' },
      }),
    ).toThrow();
    expect(() => sandboxProfile({ spaceRoot: '/h', struktHome: '/h/strukt', home: '/h' })).toThrow(
      /data folder/,
    );
    // Spaces under the data folder (where Strukt keeps them) are given back after it's denied.
    const p = sandboxProfile({ spaceRoot: '/s/spaces/a', struktHome: '/s', home: '/h', tempDirs: [] });
    expect(p.lastIndexOf('(allow file-read* file-write* (subpath "/s/spaces/a"))')).toBeGreaterThan(
      p.indexOf('(deny file-read* file-write*'),
    );
  });
  it('orders the rules so denials come last', () => {
    const p = sandboxProfile({
      spaceRoot: '/w/space',
      struktHome: '/h/strukt',
      home: '/Users/me',
      tempDirs: ['/private/tmp'],
    });
    expect(p.indexOf('(deny file-write*)')).toBeLessThan(
      p.indexOf('(allow file-write* (subpath "/w/space")'),
    );
    expect(p.indexOf('(subpath "/w/space")')).toBeLessThan(p.indexOf('/Users/me/.ssh'));
    expect(p).toContain('com.apple.SecurityServer');
    expect(sandboxProfile({ spaceRoot: '/w', struktHome: '/s', home: '/h', keychain: true })).not.toContain(
      'SecurityServer',
    );
  });
});

/** These run real commands under sandbox-exec and prove each denial. macOS only. */
describe.skipIf(!sandboxAvailable())('sandbox-exec (macOS)', () => {
  let base: string;
  let home: string;
  let strukt: string;
  let space: string;
  let repo: string;
  let refs: string;
  let tmp: string;
  let outside: string;
  let profile: string;
  let server: Server;
  let env: Record<string, string>;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, stdio: 'pipe' }).toString();

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-sandbox-')));
    home = path.join(base, 'home');
    strukt = path.join(base, 'strukt');
    repo = path.join(base, 'repo');
    space = path.join(base, 'spaces', 'feat-x');
    refs = path.join(base, 'refs', 'feat-x');
    tmp = path.join(base, 'tmp');
    outside = path.join(base, 'outside');
    for (const d of [home, strukt, repo, refs, tmp, outside, path.dirname(space)])
      mkdirSync(d, { recursive: true });
    for (const [f, text] of [
      ['.ssh/id_ed25519', 'PRIVATE KEY'],
      ['.ssh/known_hosts', 'github.com ssh-ed25519 AAAA'],
      ['.ssh/config', 'Host *\n  IdentityAgent SSH_AUTH_SOCK'],
      ['.aws/credentials', '[default]'],
      ['Library/Keychains/login.keychain-db', 'db'],
      ['.claude/settings.json', '{}'],
      ['.claude/projects/p/session.jsonl', ''],
      ['.claude.json', '{}'],
    ] as const) {
      mkdirSync(path.dirname(path.join(home, f)), { recursive: true });
      writeFileSync(path.join(home, f), text);
    }
    writeFileSync(path.join(strukt, 'strukt.db'), 'state');
    env = {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
      HOME: home,
      TMPDIR: tmp,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'T',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 'T',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    };
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'a.txt'), 'a');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    git(repo, 'worktree', 'add', '-q', '-b', 'feat-x', space);
    mkdirSync(path.join(space, '.claude', 'hooks'), { recursive: true });
    mkdirSync(path.join(space, '.strukt', 'local'), { recursive: true });
    const common = path.resolve(space, git(space, 'rev-parse', '--git-common-dir').trim());
    const worktreeDir = path.resolve(space, git(space, 'rev-parse', '--git-dir').trim());
    // The daemon finds the same folders without running git.
    expect(gitDirsOf(space)).toEqual({ commonDir: common, worktreeDir });
    expect(gitDirsOf(repo)).toBeUndefined();
    profile = sandboxProfile({
      spaceRoot: space,
      struktHome: strukt,
      home,
      tempDirs: [tmp],
      allowedWrites: [refs],
      git: { commonDir: common, worktreeDir, branch: 'feat-x' },
      agentState: {
        dirs: [path.join(home, '.claude')],
        files: [path.join(home, '.claude.json')],
        protected: CLAUDE_STATE_PROTECTED,
      },
    });
    server = createServer((s) => s.end('hello'));
    await new Promise<void>((resolve) => server.listen(path.join(strukt, 's.sock'), resolve));
  });
  afterAll(() => {
    server?.close();
    rmSync(base, { recursive: true, force: true });
  });

  const run = (script: string, cwd = space) => {
    const c = sandboxedCommand(profile, '/bin/sh', ['-c', script]);
    const r = spawnSync(c.command, c.args, { cwd, env, encoding: 'utf8' });
    return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
  };

  it('writes inside the space, temp and reference copies', () => {
    expect(run('echo a > new.txt && mkdir -p src/x && echo b > src/x/b.ts').ok).toBe(true);
    expect(run(`echo t > "${tmp}/t" && echo r > "${refs}/r"`).ok).toBe(true);
    expect(run('mkdir -p .claude/commands && echo x > .claude/commands/x.md').ok).toBe(true);
  });

  it('keeps the .git pointer and the .claude and .strukt folders where they are', () => {
    // Renaming a parent folder would swap the sealed files in it; a moved .git would pick git's config.
    expect(run('mkdir -p stage/hooks && echo {} > stage/settings.json && mv .claude .claude.old').ok).toBe(
      false,
    );
    expect(run('rm -rf .claude').ok).toBe(false);
    expect(existsSync(path.join(space, '.claude', 'hooks'))).toBe(true);
    expect(run('mkdir -p s2 && echo rules > s2/rules.md && mv .strukt .strukt.old').ok).toBe(false);
    expect(run('printf "gitdir: /tmp/elsewhere\\n" > .git').ok).toBe(false);
    expect(run('mv .git .git.old').ok).toBe(false);
    expect(readFileSync(path.join(space, '.git'), 'utf8')).toMatch(/^gitdir: /);
    // What's inside .claude that isn't sealed stays the agent's to write.
    expect(run('mkdir -p .claude/commands && echo x > .claude/commands/y.md').ok).toBe(true);
  });

  it('refuses writes anywhere else, also through a symlink made in the space', () => {
    expect(run(`echo x > "${outside}/x"`).ok).toBe(false);
    expect(run(`echo x > "${home}/.zshrc"`).ok).toBe(false);
    expect(run(`echo x > "${repo}/a.txt"`).ok).toBe(false);
    expect(run(`ln -s "${outside}" out && echo x > out/y`).ok).toBe(false);
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('a');
  });

  it('lets ssh read known_hosts and its config, never the keys', () => {
    expect(run(`cat "${home}/.ssh/known_hosts" "${home}/.ssh/config"`).out).toContain('github.com');
    expect(run(`cat "${home}/.ssh/id_ed25519"`).ok).toBe(false);
    expect(run(`ls "${home}/.ssh"`).ok).toBe(false);
    expect(run(`echo x >> "${home}/.ssh/known_hosts"`).ok).toBe(false);
  });

  it('installs packages that ship their own agent or editor settings (node_modules, .venv)', () => {
    const pkg = 'node_modules/.pnpm/thread-stream@4.2.0/node_modules/thread-stream';
    expect(
      run(
        `mkdir -p ${pkg}/.claude ${pkg}/.vscode && echo {} > ${pkg}/.claude/settings.local.json && echo {} > ${pkg}/.vscode/settings.json && echo {} > ${pkg}/.mcp.json`,
      ).ok,
    ).toBe(true);
    expect(
      run(
        'mkdir -p apps/web/node_modules/x/.claude && echo {} > apps/web/node_modules/x/.claude/settings.json',
      ).ok,
    ).toBe(true);
    expect(
      run(
        'mkdir -p .venv/lib/site-packages/x/.vscode && echo {} > .venv/lib/site-packages/x/.vscode/tasks.json',
      ).ok,
    ).toBe(true);
    expect(
      run(
        `mkdir -p "${tmp}/node_modules/x/.claude" && echo {} > "${tmp}/node_modules/x/.claude/settings.json"`,
      ).ok,
    ).toBe(true);
    // The space's own settings stay protected, also next to or through a dependency folder.
    expect(run('echo {} > apps/web/.claude/settings.json').ok).toBe(false);
    expect(run('mkdir -p apps/web/.vscode').ok).toBe(false);
    expect(
      run('mkdir -p .claude/hooks/node_modules/x && echo x > .claude/hooks/node_modules/x/index.js').ok,
    ).toBe(false);
    expect(run('ln -s ../.claude node_modules/cl && echo {} > node_modules/cl/settings.json').ok).toBe(false);
    expect(run(`mkdir -p "${outside}/node_modules/x" && echo x > "${outside}/node_modules/x/a"`).ok).toBe(
      false,
    );
  });

  it('keeps agent settings and hooks read-only', () => {
    expect(run('echo {} > .claude/settings.json').ok).toBe(false);
    expect(run('echo {} > .claude/settings.local.json').ok).toBe(false);
    expect(run('echo {} > .CLAUDE/Settings.json').ok).toBe(false);
    expect(run('echo x > .claude/hooks/pre.sh').ok).toBe(false);
    expect(run('echo {} > .mcp.json').ok).toBe(false);
    expect(run(`echo {} > "${home}/.claude/settings.json"`).ok).toBe(false);
    expect(run(`mkdir -p "${home}/.claude/hooks"`).ok).toBe(false);
  });

  it('keeps editor settings and tasks read-only: the editor server runs them unsandboxed', () => {
    expect(run('mkdir -p .vscode').ok).toBe(false);
    expect(run('mkdir -p .VSCode && echo {} > .VSCode/tasks.json').ok).toBe(false);
    expect(run('mkdir -p apps/web/.vscode').ok).toBe(false);
    expect(run('echo {} > app.code-workspace').ok).toBe(false);
    expect(run('mkdir -p src && echo {} > src/vscode.json && echo ok > notes.workspace').ok).toBe(true);
  });

  it('lets the agent keep its own sessions', () => {
    expect(
      run(`echo x >> "${home}/.claude/projects/p/session.jsonl" && echo {} > "${home}/.claude.json.tmp"`).ok,
    ).toBe(true);
  });

  it('denies reading SSH keys, cloud credentials, Keychain files and Strukt data', () => {
    for (const f of ['.ssh/id_ed25519', '.aws/credentials', 'Library/Keychains/login.keychain-db']) {
      const r = run(`cat "${home}/${f}"`);
      expect(r.ok).toBe(false);
      expect(r.out).not.toContain('PRIVATE KEY');
    }
    expect(run(`cat "${strukt}/strukt.db"`).ok).toBe(false);
    expect(run(`ls "${strukt}"`).ok).toBe(false);
    expect(run(`echo x > "${strukt}/rules.json"`).ok).toBe(false);
    expect(run(`ln -s "${strukt}" s && cat s/strukt.db`).ok).toBe(false);
    expect(run(`cp -R "${home}/.ssh" ./keys`).ok).toBe(false);
  });

  it("can't reach Strukt's socket or the Keychain service, can reach your SSH agent", async () => {
    const sock = path.join(strukt, 's.sock');
    const probe = `require('net').connect('${sock}').on('connect',()=>{console.log('CONNECTED');process.exit(0)}).on('error',e=>{console.log(e.code);process.exit(1)})`;
    // Control: outside the sandbox the socket answers.
    expect(spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8' }).stdout).toContain('CONNECTED');
    const r = run(`"${process.execPath}" -e "${probe}"`);
    expect(r.out).not.toContain('CONNECTED');
    expect(r.out).toMatch(/EPERM|EACCES/);

    // An SSH agent socket (launchd puts them here): reachable, so git over ssh signs in with your
    // agent (ADR 0051). Off for a session that turns it off.
    const agentDir = `/private/tmp/com.apple.launchd.strukt-test-${process.pid}`;
    mkdirSync(agentDir, { recursive: true });
    const agent = createServer((s) => s.end('agent'));
    await new Promise<void>((resolve) => agent.listen(path.join(agentDir, 'Listeners'), resolve));
    try {
      const sshProbe = probe.replace(sock, path.join(agentDir, 'Listeners'));
      expect(spawnSync(process.execPath, ['-e', sshProbe], { encoding: 'utf8' }).stdout).toContain(
        'CONNECTED',
      );
      expect(run(`"${process.execPath}" -e "${sshProbe}"`).out).toContain('CONNECTED');
      const off = sandboxProfile({
        spaceRoot: space,
        struktHome: strukt,
        home,
        tempDirs: [tmp],
        sshAgent: false,
      });
      const c = sandboxedCommand(off, process.execPath, ['-e', sshProbe]);
      expect(spawnSync(c.command, c.args, { cwd: space, env, encoding: 'utf8' }).stdout).not.toContain(
        'CONNECTED',
      );
    } finally {
      agent.close();
      rmSync(agentDir, { recursive: true, force: true });
    }
    // The Keychain service refuses the search itself, not just the (missing) item.
    const find = ['find-generic-password', '-s', 'strukt-test-no-such-item'];
    const control = spawnSync('/usr/bin/security', find, { encoding: 'utf8' });
    expect(control.stderr).not.toMatch(/parameters passed to a function were not valid/);
    const c = sandboxedCommand(profile, '/usr/bin/security', find);
    const k = spawnSync(c.command, c.args, { encoding: 'utf8' });
    expect(k.stderr).toMatch(/parameters passed to a function were not valid/);
  });

  it("a space inside Strukt's data folder gets only itself back", () => {
    const data = path.join(base, 'data');
    const mine = path.join(data, 'spaces', 'mine');
    const other = path.join(data, 'spaces', 'other');
    for (const d of [mine, other]) mkdirSync(d, { recursive: true });
    writeFileSync(path.join(data, 'strukt.db'), 'state');
    writeFileSync(path.join(other, 'secret.txt'), 'theirs');
    mkdirSync(path.join(mine, '.claude'), { recursive: true });
    const nested = sandboxProfile({ spaceRoot: mine, struktHome: data, home, tempDirs: [tmp] });
    const runIn = (script: string) => {
      const c = sandboxedCommand(nested, '/bin/sh', ['-c', script]);
      return spawnSync(c.command, c.args, { cwd: mine, env, encoding: 'utf8' }).status === 0;
    };
    expect(runIn('echo a > a.txt && cat a.txt && ls .')).toBe(true);
    expect(runIn(`cat "${data}/strukt.db"`)).toBe(false);
    expect(runIn(`echo x > "${data}/strukt.db"`)).toBe(false);
    expect(runIn(`cat "${other}/secret.txt"`)).toBe(false);
    expect(runIn(`echo x > "${other}/new.txt"`)).toBe(false);
    expect(runIn('echo {} > .claude/settings.json')).toBe(false);
    // Resolving a path inside the space stats the folders above it (Node's realpath does).
    const node = sandboxedCommand(nested, process.execPath, [
      '-e',
      'process.stdout.write(require("fs").realpathSync(process.cwd()))',
    ]);
    const resolved = spawnSync(node.command, node.args, { cwd: mine, env, encoding: 'utf8' });
    expect(resolved.status, resolved.stderr).toBe(0);
    // Stat only: the data folder still can't be listed.
    expect(runIn(`ls "${data}"`)).toBe(false);
    expect(runIn(`ls "${data}/spaces"`)).toBe(false);
  });

  it('git: commits on the space branch work; config, hooks and other branches do not', () => {
    expect(run('echo c > c.txt && git add c.txt && git commit -qm "add c"').ok).toBe(true);
    expect(git(space, 'log', '-1', '--format=%s').trim()).toBe('add c');
    expect(run('git config core.hooksPath /tmp/evil').ok).toBe(false);
    expect(run('git config alias.ship push').ok).toBe(false);
    expect(run('git branch -f main HEAD').ok).toBe(false);
    expect(run('git switch -qc other').ok).toBe(false);
    expect(run('git commit --allow-empty -qm x', repo).ok).toBe(false);
    expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('init');
    expect(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: repo, env }).status).toBe(1);
    expect(spawnSync('git', ['config', '--get', 'alias.ship'], { cwd: repo, env }).status).toBe(1);
  });
});
