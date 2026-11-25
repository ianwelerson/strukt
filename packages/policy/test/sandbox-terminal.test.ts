/**
 * The rules that make an agent's shell work like your terminal (ADR 0056), run for real under
 * sandbox-exec: public keys and ssh includes readable, new branches allowed, existing branches,
 * keys and an SSH agent that's turned off still out of reach. macOS only.
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  branchesOf,
  gitDirsOf,
  sandboxAvailable,
  sandboxedCommand,
  sandboxProfile,
  sshConfigIncludes,
} from '../src/sandbox';

describe('sshConfigIncludes and branchesOf (files)', () => {
  let home: string;
  beforeAll(() => {
    home = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-ssh-')));
    mkdirSync(path.join(home, '.ssh', 'hosts'), { recursive: true });
    mkdirSync(path.join(home, '.colima'), { recursive: true });
    writeFileSync(
      path.join(home, '.ssh', 'config'),
      'Include work.conf\nInclude ~/.ssh/hosts/*.conf ~/.colima/ssh_config\ninclude id_ed25519\nHost *\n  IdentityAgent ~/.ssh/agent.sock\n',
    );
    writeFileSync(path.join(home, '.ssh', 'work.conf'), 'Include nested.conf\nHost work\n');
    writeFileSync(path.join(home, '.ssh', 'nested.conf'), 'Host nested\n');
    writeFileSync(path.join(home, '.ssh', 'hosts', 'a.conf'), 'Host a\n');
    writeFileSync(path.join(home, '.ssh', 'hosts', 'b.txt'), 'Host b\n');
    writeFileSync(path.join(home, '.colima', 'ssh_config'), 'Host colima\n');
    writeFileSync(path.join(home, '.ssh', 'id_ed25519'), '-----BEGIN OPENSSH PRIVATE KEY-----\nx\n'); // strukt:allow-secret
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it('finds the included files in ~/.ssh, never a key, and follows includes in them', () => {
    expect(sshConfigIncludes(home)).toEqual(
      ['hosts/a.conf', 'nested.conf', 'work.conf'].map((f) => path.join(home, '.ssh', f)),
    );
    expect(sshConfigIncludes(path.join(home, 'nobody'))).toEqual([]);
  });

  it('lists loose and packed branches', () => {
    const common = path.join(home, 'git');
    mkdirSync(path.join(common, 'refs', 'heads', 'feat'), { recursive: true });
    writeFileSync(path.join(common, 'refs', 'heads', 'main'), 'x');
    writeFileSync(path.join(common, 'refs', 'heads', 'feat', 'a'), 'x');
    writeFileSync(path.join(common, 'refs', 'heads', 'feat', 'a.lock'), 'x');
    writeFileSync(
      path.join(common, 'packed-refs'),
      `# pack-refs with: peeled\n${'a'.repeat(40)} refs/heads/release\n${'b'.repeat(40)} refs/tags/v1\n`,
    );
    expect(branchesOf(common)).toEqual(['feat/a', 'main', 'release']);
  });
});

describe('sandboxProfile (text) for your terminal', () => {
  it('only allows new branches when every existing one can be named', () => {
    const at = (others: string[]) =>
      sandboxProfile({
        spaceRoot: '/w/s',
        struktHome: '/x',
        home: '/h',
        tempDirs: [],
        git: { commonDir: '/r/.git', branch: 'feat', otherBranches: others },
      });
    expect(at(['main'])).not.toContain('(subpath "/r/.git/refs/heads")');
    expect(at(['main'])).toContain('/r/\\.git/refs/heads/main(\\.lock)?$');
    expect(at(['we"ird'])).toContain('(subpath "/r/.git/refs/heads")');
  });
});

describe.skipIf(!sandboxAvailable())('sandbox-exec: an agent shell like your terminal (macOS)', () => {
  let base: string;
  let home: string;
  let strukt: string;
  let repo: string;
  let space: string;
  let tmp: string;
  let env: Record<string, string>;
  let profile: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, stdio: 'pipe' }).toString();

  beforeAll(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-term-')));
    home = path.join(base, 'home');
    strukt = path.join(base, 'strukt');
    repo = path.join(base, 'repo');
    space = path.join(base, 'spaces', 'feat-x');
    tmp = path.join(base, 'tmp');
    for (const d of [home, strukt, repo, tmp, path.dirname(space)]) mkdirSync(d, { recursive: true });
    for (const [f, text] of [
      ['.ssh/id_ed25519', '-----BEGIN OPENSSH PRIVATE KEY-----\nsecret\n'], // strukt:allow-secret
      ['.ssh/id_ed25519.pub', 'ssh-ed25519 AAAA me@mac'],
      ['.ssh/allowed_signers', 'me@mac ssh-ed25519 AAAA'],
      ['.ssh/config', 'Include work.conf\nInclude stolen\n'],
      ['.ssh/work.conf', 'Host work\n'],
      ['.ssh/stolen', '-----BEGIN RSA PRIVATE KEY-----\nsecret\n'], // strukt:allow-secret
    ] as const) {
      mkdirSync(path.dirname(path.join(home, f)), { recursive: true });
      writeFileSync(path.join(home, f), text);
    }
    env = {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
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
    git(repo, 'branch', 'packed-one');
    git(repo, 'branch', 'other');
    git(repo, 'pack-refs', '--all');
    git(repo, 'branch', 'loose-one');
    git(repo, 'worktree', 'add', '-q', '-b', 'feat-x', space);
    const dirs = gitDirsOf(space)!;
    profile = sandboxProfile({
      spaceRoot: space,
      struktHome: strukt,
      home,
      tempDirs: [tmp],
      git: { ...dirs, branch: 'feat-x', otherBranches: branchesOf(dirs.commonDir) },
      sshIncludes: sshConfigIncludes(home),
    });
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const run = (script: string, p = profile) => {
    const c = sandboxedCommand(p, '/bin/sh', ['-c', script]);
    const r = spawnSync(c.command, c.args, { cwd: space, env, encoding: 'utf8' });
    return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
  };

  it('reads public keys, allowed signers and included ssh configs, never a private key', () => {
    expect(run(`cat "${home}/.ssh/id_ed25519.pub" "${home}/.ssh/allowed_signers"`).out).toContain(
      'ssh-ed25519',
    );
    expect(run(`cat "${home}/.ssh/work.conf"`).out).toContain('Host work');
    for (const f of ['id_ed25519', 'stolen']) {
      const r = run(`cat "${home}/.ssh/${f}"`);
      expect(r.ok).toBe(false);
      expect(r.out).not.toContain('secret');
    }
    expect(run(`ln -s "${home}/.ssh/id_ed25519" k.pub && cat k.pub`).out).not.toContain('secret');
    expect(run(`ls "${home}/.ssh"`).ok).toBe(false);
  });

  it('makes and deletes new branches, never moves the ones that were there', () => {
    expect(run('git switch -qc scratch && git commit -q --allow-empty -m s && git switch -q feat-x').ok).toBe(
      true,
    );
    expect(run('git branch -q -D scratch').ok).toBe(true);
    expect(run('git branch -q nested/new && git branch -q -D nested/new').ok).toBe(true);
    for (const b of ['main', 'other', 'packed-one', 'loose-one']) {
      expect(run(`git update-ref refs/heads/${b} HEAD`).ok).toBe(false);
      expect(run(`git branch -q -D ${b}`).ok).toBe(false);
    }
    expect(git(repo, 'branch', '--list').split('\n').filter(Boolean).length).toBe(5);
    // The space's own branch still moves.
    expect(run('git commit -q --allow-empty -m own').ok).toBe(true);
  });

  it('keeps an SSH agent socket that is turned off unreachable, wherever it is', async () => {
    const dir = path.join(base, 'agent');
    mkdirSync(dir);
    const sock = path.join(dir, 'agent.sock');
    const server = createServer((s) => s.end('agent'));
    await new Promise<void>((resolve) => server.listen(sock, resolve));
    const probe = `require('net').connect('${sock}').on('connect',()=>{console.log('CONNECTED');process.exit(0)}).on('error',e=>{console.log(e.code);process.exit(1)})`;
    // The server answers only while this process isn't blocked: run the probe asynchronously.
    const reach = (p: string) =>
      new Promise<string>((resolve) => {
        const c = sandboxedCommand(p, process.execPath, ['-e', probe]);
        execFile(c.command, c.args, { env, timeout: 10_000 }, (_e, out) => resolve(String(out)));
      });
    try {
      const on = sandboxProfile({
        spaceRoot: space,
        struktHome: strukt,
        home,
        tempDirs: [tmp],
        sshAgentSocket: sock,
      });
      expect(await reach(on)).toContain('CONNECTED');
      const off = sandboxProfile({
        spaceRoot: space,
        struktHome: strukt,
        home,
        tempDirs: [tmp],
        sshAgent: false,
        sshAgentSocket: sock,
      });
      expect(await reach(off)).not.toContain('CONNECTED');
      expect(off).toContain('(path-regex #"^/private/(tmp|var/run)/com\\.apple\\.launchd\\.[^/]+/")');
    } finally {
      server.close();
    }
  });
});
