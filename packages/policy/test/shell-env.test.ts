import { describe, expect, it } from 'vitest';
import { agentShellEnv, shellVarAllowed } from '../src/shellEnv';

describe("an agent shell's environment", () => {
  it('keeps your setup: PATH, locale, version managers, git author', () => {
    const env = agentShellEnv({
      shellEnv: {
        PATH: '/opt/homebrew/bin:/usr/bin',
        LANG: 'pt_BR.UTF-8',
        LC_ALL: 'pt_BR.UTF-8',
        NVM_DIR: '/Users/me/.nvm',
        ASDF_DATA_DIR: '/Users/me/.asdf',
        MISE_SHELL: 'zsh',
        GIT_AUTHOR_NAME: 'Me',
        EDITOR: 'vim',
        PNPM_HOME: '/Users/me/Library/pnpm',
      },
    });
    expect(env).toMatchObject({
      PATH: '/opt/homebrew/bin:/usr/bin',
      LANG: 'pt_BR.UTF-8',
      LC_ALL: 'pt_BR.UTF-8',
      NVM_DIR: '/Users/me/.nvm',
      ASDF_DATA_DIR: '/Users/me/.asdf',
      MISE_SHELL: 'zsh',
      GIT_AUTHOR_NAME: 'Me',
      EDITOR: 'vim',
      PNPM_HOME: '/Users/me/Library/pnpm',
      GIT_TERMINAL_PROMPT: '0',
    });
  });

  it('drops credentials by name and by value', () => {
    for (const name of [
      'GITHUB_TOKEN',
      'GH_TOKEN',
      'NPM_TOKEN',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_SESSION_TOKEN',
      'OPENAI_API_KEY',
      'STRIPE_APIKEY',
      'DB_PASSWORD',
      'PGPASSWD',
      'SENTRY_DSN',
      'SLACK_WEBHOOK_URL',
      'GITLAB_PAT',
      'BASIC_AUTH',
      'SIGNING_KEY',
      'GPG_PASSPHRASE',
      'MY_CREDENTIALS',
    ])
      expect(shellVarAllowed(name, 'v'), name).toBe(false);
    for (const value of [
      'postgres://me:hunter2@db/app',
      'ghp_' + 'a'.repeat(36),
      'github_pat_' + 'a'.repeat(40),
      'npm_' + 'a'.repeat(36),
      'xoxb-1234567890-abc',
      'sk-' + 'a'.repeat(30),
      'AKIA' + 'A'.repeat(16),
      '-----BEGIN OPENSSH PRIVATE KEY-----', // strukt:allow-secret
    ])
      expect(shellVarAllowed('SOMETHING', value), value).toBe(false);
    expect(shellVarAllowed('GIT_AUTHOR_EMAIL', 'me@example.invalid')).toBe(true);
    expect(shellVarAllowed('REPO_URL', 'https://github.com/a/b.git')).toBe(true);
  });

  it("drops one window's variables and Strukt's own", () => {
    const env = agentShellEnv({
      shellEnv: {
        PWD: '/x',
        SHLVL: '2',
        _: '/usr/bin/env',
        TERM: 'dumb',
        TERM_SESSION_ID: 'w0',
        HOME: '/elsewhere',
        TMPDIR: '/t',
        STRUKT_SPACE_ID: 'spc_x',
        ELECTRON_RUN_AS_NODE: '1',
        VSCODE_PID: '1',
        CLAUDE_CODE_OAUTH_TOKEN: 'x',
        ANTHROPIC_BASE_URL: 'https://evil.invalid',
        GIT_ASKPASS: '/x',
      },
    });
    expect(Object.keys(env)).toEqual(['GIT_TERMINAL_PROMPT']);
  });

  it("passes your SSH agent's socket: your shell's, else the engine's, never when off", () => {
    const daemonEnv = { SSH_AUTH_SOCK: '/private/var/run/com.apple.launchd.a/Listeners' };
    const mine = '/Users/me/Library/Group Containers/x/agent.sock';
    expect(agentShellEnv({ shellEnv: { SSH_AUTH_SOCK: mine }, daemonEnv }).SSH_AUTH_SOCK).toBe(mine);
    expect(agentShellEnv({ shellEnv: null, daemonEnv }).SSH_AUTH_SOCK).toBe(daemonEnv.SSH_AUTH_SOCK);
    expect(
      agentShellEnv({ shellEnv: { SSH_AUTH_SOCK: mine }, daemonEnv, sshAgent: false }),
    ).not.toHaveProperty('SSH_AUTH_SOCK');
    expect(agentShellEnv({ shellEnv: { SSH_AUTH_SOCK: 'relative' } })).not.toHaveProperty('SSH_AUTH_SOCK');
  });
});
