import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  commonToolDirs,
  findCommand,
  loginShellPath,
  mergePaths,
  readLoginShellEnv,
  readLoginShellPath,
  resolveCommand,
  SHELL_PATH_TIMEOUT_MS,
  type ShellRunner,
} from './shellPath';

const answer =
  (out: string): ShellRunner =>
  async () =>
    out;

describe('loginShellPath', () => {
  it('puts the login shell PATH first and keeps the current one', async () => {
    const path = await loginShellPath(
      { SHELL: '/bin/zsh', HOME: '/Users/me', PATH: '/usr/bin:/bin' },
      {
        run: answer(
          'motd noise\n__STRUKT_PATH__/opt/homebrew/bin:/Users/me/.nvm/bin:/usr/bin__STRUKT_PATH__',
        ),
      },
    );
    expect(path.split(':').slice(0, 4)).toEqual([
      '/opt/homebrew/bin',
      '/Users/me/.nvm/bin',
      '/usr/bin',
      '/bin',
    ]);
    expect(path).toContain('/Users/me/.local/bin');
  });

  it('falls back to the usual tool folders when the shell fails', async () => {
    const path = await loginShellPath(
      { HOME: '/Users/me', PATH: '/usr/bin:/bin' },
      {
        run: async () => {
          throw new Error('timeout');
        },
      },
    );
    expect(path.startsWith('/usr/bin:/bin:')).toBe(true);
    expect(path).toContain('/opt/homebrew/bin');
  });

  it('reads with markers, asynchronously, with a timeout long enough for a heavy profile', async () => {
    let seen: { shell: string; script: string; timeoutMs: number } | undefined;
    const run: ShellRunner = async (shell, script, _env, timeoutMs) => {
      seen = { shell, script, timeoutMs };
      return 'Welcome!\n__STRUKT_PATH__/a:/b__STRUKT_PATH__\nbye';
    };
    expect(await readLoginShellPath({ SHELL: '/bin/bash' }, { run })).toBe('/a:/b');
    expect(seen).toMatchObject({ shell: '/bin/bash', timeoutMs: SHELL_PATH_TIMEOUT_MS });
    expect(seen!.script).toContain('__STRUKT_PATH__');
    expect(SHELL_PATH_TIMEOUT_MS).toBeGreaterThan(3000);
    // No markers in what came back: nothing is guessed from banner text.
    expect(await readLoginShellPath({}, { run: answer('/usr/bin:/bin') })).toBeNull();
  });

  it('reads a real login shell', async () => {
    const path = await readLoginShellPath({ SHELL: '/bin/sh', PATH: '/usr/bin:/bin', HOME: tmpdir() });
    expect(path).toContain('/usr/bin');
  });

  it('merges without repeats or empty entries', () => {
    expect(mergePaths('/a::/b', '/b:/c', undefined)).toBe('/a:/b:/c');
  });
});

describe('commonToolDirs', () => {
  it('adds the nvm, fnm and asdf shim folders', () => {
    const home = mkdtempSync(join(tmpdir(), 'strukt-home-'));
    try {
      for (const v of ['v18.20.4', 'v22.11.0', 'v20.9.0', 'system'])
        mkdirSync(join(home, '.nvm', 'versions', 'node', v, 'bin'), { recursive: true });
      const dirs = commonToolDirs(home);
      expect(dirs).toContain(join(home, '.nvm', 'versions', 'node', 'v22.11.0', 'bin'));
      expect(dirs).not.toContain(join(home, '.nvm', 'versions', 'node', 'v18.20.4', 'bin'));
      expect(dirs).toContain(join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'));
      expect(dirs).toContain(join(home, '.asdf', 'shims'));
      // Their own folders when set, and the Node nvm has on now.
      const custom = commonToolDirs(home, {
        ASDF_DATA_DIR: '/opt/asdf',
        FNM_DIR: '/opt/fnm',
        NVM_BIN: '/n/bin',
      });
      expect(custom).toEqual(
        expect.arrayContaining(['/opt/asdf/shims', '/opt/fnm/aliases/default/bin', '/n/bin']),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('resolveCommand', () => {
  it('finds a tool installed after the engine started, in ~/.local/bin', async () => {
    const home = mkdtempSync(join(tmpdir(), 'strukt-home-'));
    try {
      const env = { HOME: home, PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' };
      let shellAsked = 0;
      const run: ShellRunner = async () => {
        shellAsked++;
        return '__STRUKT_PATH__/usr/bin__STRUKT_PATH__';
      };
      const before = await resolveCommand('uvx-test-tool', env, { run });
      expect(before.command).toBeNull();
      // Not found: the login shell was read again, not a cached PATH.
      expect(shellAsked).toBe(1);
      // The uv installer puts uvx in ~/.local/bin.
      mkdirSync(join(home, '.local', 'bin'), { recursive: true });
      writeFileSync(join(home, '.local', 'bin', 'uvx-test-tool'), '#!/bin/sh\n');
      chmodSync(join(home, '.local', 'bin', 'uvx-test-tool'), 0o755);
      const after = await resolveCommand('uvx-test-tool', env, { run });
      expect(after.command).toBe(join(home, '.local', 'bin', 'uvx-test-tool'));
      expect(after.path.split(':')).toContain(join(home, '.local', 'bin'));
      expect(shellAsked).toBe(1);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('finds a tool on a folder only the login shell adds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'strukt-bin-'));
    try {
      writeFileSync(join(dir, 'mytool-test'), '#!/bin/sh\n');
      chmodSync(join(dir, 'mytool-test'), 0o755);
      const found = await resolveCommand(
        'mytool-test',
        { HOME: tmpdir(), PATH: '/usr/bin' },
        { run: answer(`__STRUKT_PATH__${dir}:/usr/bin__STRUKT_PATH__`) },
      );
      expect(found.command).toBe(join(dir, 'mytool-test'));
      expect(found.path.split(':')[0]).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips files that are not programs and checks paths as they are', () => {
    const dir = mkdtempSync(join(tmpdir(), 'strukt-bin-'));
    try {
      writeFileSync(join(dir, 'plain'), 'x');
      expect(findCommand('plain', dir)).toBeNull();
      expect(findCommand('/bin/sh', '')).toBe('/bin/sh');
      expect(findCommand('', dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('readLoginShellEnv', () => {
  it('reads every variable between the markers, values with newlines too', async () => {
    const vars = await readLoginShellEnv(
      { SHELL: '/bin/zsh' },
      {
        run: answer(
          'Welcome!\n__STRUKT_ENV__PATH=/opt/homebrew/bin:/usr/bin\0LANG=en_US.UTF-8\0MULTI=a\nb=c\0BAD NAME=x\0__STRUKT_ENV__tail',
        ),
      },
    );
    expect(vars).toEqual({ PATH: '/opt/homebrew/bin:/usr/bin', LANG: 'en_US.UTF-8', MULTI: 'a\nb=c' });
  });

  it('is null when the shell fails or prints no markers', async () => {
    expect(await readLoginShellEnv({}, { run: answer('nothing') })).toBeNull();
    expect(
      await readLoginShellEnv(
        {},
        {
          run: async () => {
            throw new Error('timeout');
          },
        },
      ),
    ).toBeNull();
  });
});
