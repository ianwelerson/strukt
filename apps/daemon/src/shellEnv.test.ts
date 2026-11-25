import { describe, expect, it } from 'vitest';
import { adoptLoginShellPath, loginShellVars } from './shellEnv';

const shellPath = (path: string, more = '') =>
  `motd\n__STRUKT_ENV__PATH=${path}\0LANG=en_US.UTF-8\0${more}__STRUKT_ENV__`;

describe('the engine’s PATH', () => {
  it('starts with the login shell’s PATH when it answers in time', async () => {
    const env: NodeJS.ProcessEnv = { HOME: '/Users/me', PATH: '/usr/bin:/bin' };
    await adoptLoginShellPath(env, { run: async () => shellPath('/opt/homebrew/bin:/usr/bin') });
    expect(env.PATH!.split(':').slice(0, 3)).toEqual(['/opt/homebrew/bin', '/usr/bin', '/bin']);
  });

  it('doesn’t wait for a slow shell, and takes its PATH when it answers', async () => {
    const env: NodeJS.ProcessEnv = { HOME: '/Users/me', PATH: '/usr/bin:/bin' };
    let answer!: (out: string) => void;
    const slow = new Promise<string>((r) => (answer = r));
    await adoptLoginShellPath(env, { run: () => slow, waitMs: 10 });
    // Started with the usual tool folders.
    expect(env.PATH).toContain('/opt/homebrew/bin');
    expect(env.PATH).not.toContain('/Users/me/.pyenv/shims');
    answer(shellPath('/Users/me/.pyenv/shims:/usr/bin'));
    await new Promise((r) => setTimeout(r, 5));
    expect(env.PATH!.split(':')[0]).toBe('/Users/me/.pyenv/shims');
  });

  it('keeps the rest of the login shell’s variables for agents', async () => {
    const env: NodeJS.ProcessEnv = { HOME: '/Users/me', PATH: '/usr/bin' };
    await adoptLoginShellPath(env, {
      run: async () => shellPath('/usr/bin', 'NVM_DIR=/Users/me/.nvm\0MULTI=a\nb\0'),
    });
    expect(loginShellVars()).toMatchObject({
      LANG: 'en_US.UTF-8',
      NVM_DIR: '/Users/me/.nvm',
      MULTI: 'a\nb',
    });
    // The engine itself only takes the PATH.
    expect(env.LANG).toBeUndefined();
  });
});
