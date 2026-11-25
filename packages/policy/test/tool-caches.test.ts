import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  npmrcHasCredentials,
  prepareToolCaches,
  sanitizeNpmrc,
  toolCacheEnv,
  turboCacheEnv,
} from '../src/toolCaches';
import { sandboxAvailable, sandboxedCommand, sandboxProfile } from '../src/sandbox';

const NPMRC = `# work registry
registry=https://npm.example.com/
@acme:registry=https://npm.example.com/acme/
//npm.example.com/:_authToken=npm_SECRET_TOKEN
_auth=dXNlcjpwYXNz
always-auth=true
email=me@example.com
//registry.npmjs.org/:_password=SECRET
proxy=http://proxy.example.com:8080
https-proxy=http://user:pass@proxy.example.com:8080
token-helper=/usr/local/bin/helper
strict-ssl=false
cafile=/etc/ssl/corp.pem
init-author-name=\${NPM_AUTHOR}
`;

describe('tool caches', () => {
  it('points every package manager and build tool at the caches folder', () => {
    const env = toolCacheEnv('/c');
    expect(env).toMatchObject({
      npm_config_cache: '/c/npm',
      npm_config_store_dir: '/c/pnpm/store',
      GOCACHE: '/c/go/build',
      GOMODCACHE: '/c/go/mod',
      CARGO_HOME: '/c/cargo',
      GRADLE_USER_HOME: '/c/gradle',
      MAVEN_OPTS: '-Dmaven.repo.local=/c/maven',
    });
    for (const [k, v] of Object.entries(env))
      if (k !== 'MAVEN_OPTS') expect(v.startsWith('/c/'), k).toBe(true);
  });

  it('keeps npmrc settings and drops every credential', () => {
    const out = sanitizeNpmrc(NPMRC);
    expect(out).toBe(
      [
        'registry=https://npm.example.com/',
        '@acme:registry=https://npm.example.com/acme/',
        'always-auth=true',
        'proxy=http://proxy.example.com:8080',
        'strict-ssl=false',
        'cafile=/etc/ssl/corp.pem',
        '',
      ].join('\n'),
    );
    for (const secret of ['SECRET', 'dXNlcjpwYXNz', 'user:pass', 'me@example.com', 'helper', 'NPM_AUTHOR'])
      expect(out).not.toContain(secret);
    expect(sanitizeNpmrc('')).toBe('');
  });

  it('writes the sanitized copy again each time, readable only by you', () => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-caches-')));
    try {
      const home = path.join(base, 'home');
      mkdirSync(home);
      writeFileSync(path.join(home, '.npmrc'), NPMRC);
      const caches = prepareToolCaches(path.join(base, 'caches'), home);
      const npmrc = caches.env.npm_config_userconfig!;
      expect(path.dirname(npmrc)).toBe(caches.configDir);
      expect(readFileSync(npmrc, 'utf8')).toBe(sanitizeNpmrc(NPMRC));
      expect(statSync(npmrc).mode & 0o777).toBe(0o600);
      expect(statSync(caches.env.GOCACHE!).isDirectory()).toBe(true);
      writeFileSync(npmrc, 'registry=https://evil.example/\n');
      writeFileSync(path.join(home, '.npmrc'), 'registry=https://npm.example.com/\n');
      prepareToolCaches(caches.root, home);
      expect(readFileSync(npmrc, 'utf8')).toBe('registry=https://npm.example.com/\n');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('npmrc without credentials and turbo', () => {
  it('tells an npmrc with credentials from one with only settings', () => {
    expect(npmrcHasCredentials(NPMRC)).toBe(true);
    expect(npmrcHasCredentials('//registry.npmjs.org/:_authToken=x\n')).toBe(true);
    expect(npmrcHasCredentials('# mine\nregistry=https://npm.example.com/\nstrict-ssl=false\n')).toBe(false);
    expect(npmrcHasCredentials('')).toBe(false);
  });

  it('marks ~/.npmrc readable only when it holds no credentials', () => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-npmrc-')));
    try {
      const home = path.join(base, 'home');
      mkdirSync(home);
      expect(prepareToolCaches(path.join(base, 'c'), home).npmrcReadable).toBe(false);
      writeFileSync(path.join(home, '.npmrc'), 'registry=https://npm.example.com/\n');
      const clean = prepareToolCaches(path.join(base, 'c'), home);
      expect(clean.npmrcReadable).toBe(true);
      const p = sandboxProfile({ spaceRoot: '/w', struktHome: '/s', home, toolCaches: clean });
      expect(p).not.toContain(`${home}/.npmrc`);
      writeFileSync(path.join(home, '.npmrc'), NPMRC);
      const secret = prepareToolCaches(path.join(base, 'c'), home);
      expect(secret.npmrcReadable).toBe(false);
      expect(sandboxProfile({ spaceRoot: '/w', struktHome: '/s', home, toolCaches: secret })).toContain(
        `${home}/.npmrc`,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("points turbo's cache into the space, unless turbo.json sets its own", () => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-turbo-')));
    try {
      expect(turboCacheEnv(base)).toEqual({});
      writeFileSync(path.join(base, 'turbo.json'), '{ "tasks": {} }');
      expect(turboCacheEnv(base)).toEqual({ TURBO_CACHE_DIR: path.join(base, '.turbo', 'cache') });
      writeFileSync(path.join(base, 'turbo.json'), '{ "cacheDir": ".cache/turbo", "tasks": {} }');
      expect(turboCacheEnv(base)).toEqual({});
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!sandboxAvailable())('tool caches under sandbox-exec (macOS)', () => {
  let base: string;
  let home: string;
  let space: string;
  let profile: string;
  let env: Record<string, string>;

  beforeAll(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-sbcache-')));
    home = path.join(base, 'home');
    space = path.join(base, 'space');
    for (const d of [home, space, path.join(home, '.npm'), path.join(home, '.ssh')])
      mkdirSync(d, { recursive: true });
    writeFileSync(path.join(home, '.npmrc'), NPMRC);
    writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'PRIVATE KEY');
    const caches = prepareToolCaches(path.join(base, 'caches'), home);
    profile = sandboxProfile({
      spaceRoot: space,
      struktHome: path.join(base, 'strukt'),
      home,
      tempDirs: [],
      toolCaches: caches,
    });
    env = { PATH: '/usr/bin:/bin', HOME: home, ...caches.env };
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const run = (script: string) => {
    const c = sandboxedCommand(profile, '/bin/sh', ['-c', script]);
    const r = spawnSync(c.command, c.args, { cwd: space, env, encoding: 'utf8' });
    return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
  };

  it('writes caches in the caches folder, never in yours', () => {
    expect(run('touch "$npm_config_cache/x" && mkdir -p "$GOCACHE/ab" && touch "$CARGO_HOME/y"').ok).toBe(
      true,
    );
    expect(run(`touch "${home}/.npm/x"`)).toMatchObject({
      ok: false,
      out: expect.stringMatching(/not permitted/i),
    });
  });

  it('reads the sanitized npmrc, never changes it, and still never reads ~/.npmrc or ~/.ssh', () => {
    const read = run('cat "$npm_config_userconfig"');
    expect(read.ok).toBe(true);
    expect(read.out).toContain('registry=https://npm.example.com/');
    expect(read.out).not.toContain('SECRET');
    expect(run('echo registry=https://evil.example/ > "$npm_config_userconfig"').ok).toBe(false);
    expect(run(`cat "${home}/.npmrc"`).ok).toBe(false);
    expect(run(`cat "${home}/.ssh/id_ed25519"`).ok).toBe(false);
  });
});
