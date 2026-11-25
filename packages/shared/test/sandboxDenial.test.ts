import { describe, expect, it } from 'vitest';
import { agentShellHint, explainSandboxDenial, sandboxDeniedPaths } from '../src/sandboxDenial';

describe('what the sandbox blocked', () => {
  it('reads the path from the ways tools print EPERM', () => {
    const out = [
      "npm error code EPERM\nnpm error syscall open\nnpm error path /Users/me/.npm/_cacache/index-v5/ab\nnpm error Error: EPERM: operation not permitted, open '/Users/me/.npm/_cacache/tmp/x'",
      'mkdir: /Users/me/Library/Caches/go-build/aa: Operation not permitted',
      'touch: /Users/me/.gradle/x: Operation not permitted',
      'all good here',
    ].join('\n');
    expect(sandboxDeniedPaths(out)).toEqual([
      '/Users/me/.npm/_cacache/tmp/x',
      '/Users/me/Library/Caches/go-build/aa',
      '/Users/me/.gradle/x',
    ]);
    expect(sandboxDeniedPaths('Permission denied (publickey).')).toEqual([]);
    // A shell's redirect names the shell first, then the file it couldn't write.
    expect(sandboxDeniedPaths('/bin/sh: /w/spaces/other/cart.ts: Operation not permitted')).toEqual([
      '/w/spaces/other/cart.ts',
    ]);
  });

  it('says what to do instead, with ~ for your home folder', () => {
    expect(explainSandboxDenial('touch: /Users/me/.npm/x: Operation not permitted', '/Users/me')).toBe(
      "The sandbox blocked access to ~/.npm/x. Strukt points package-manager caches at its own folder, and this tool didn't use it. Set its cache to a folder in the space or in $TMPDIR.",
    );
    expect(
      explainSandboxDenial(
        'error: open /Users/me/Library/Developer/Xcode/DerivedData/App-abc/x: Operation not permitted',
        '/Users/me',
      ),
    ).toContain('-derivedDataPath build/DerivedData');
    expect(
      explainSandboxDenial('cat: /Users/me/.ssh/id_ed25519: Operation not permitted', '/Users/me'),
    ).toContain('Agents never read SSH keys');
    expect(
      explainSandboxDenial('cat: /Users/me/.aws/credentials: Operation not permitted', '/Users/me'),
    ).toContain('Credentials stay out of reach');
    expect(explainSandboxDenial('cp: /etc/hosts: Operation not permitted')).toContain(
      'Run it yourself in a terminal',
    );
    expect(
      explainSandboxDenial('cp: /w/repo/.turbo/cache/abc.tar.zst: Operation not permitted', '/Users/me'),
    ).toContain('TURBO_CACHE_DIR');
    expect(
      explainSandboxDenial('sh: /w/space/.claude/settings.json: Operation not permitted', '/Users/me'),
    ).toContain('managed by Strukt');
    expect(explainSandboxDenial('ok')).toBeNull();
  });

  it('tells the agent what to do instead, for blocked paths and for what it never gets', () => {
    const home = '/Users/me';
    const cases: [string, RegExp][] = [
      [
        'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.',
        /ssh-add/,
      ],
      ['Could not open a connection to your authentication agent.', /SSH agent/],
      ['Host key verification failed.', /connect once from their terminal/],
      [
        "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
        /Fetch over ssh.*push_branch/,
      ],
      [
        'npm error code E401\nnpm error 401 Unauthorized - GET https://npm.example/x',
        /registry tokens never reach agents/,
      ],
      ['ERR_PNPM_FETCH_401  GET https://npm.example/x: Unauthorized - 401', /space terminal/],
      [
        'failed to create root command: failed to read configuration: open /Users/me/.config/gh/config.yml: operation not permitted',
        /github tool/,
      ],
      [
        "fatal: cannot lock ref 'refs/heads/main': Unable to create '/r/.git/refs/heads/main.lock': Operation not permitted",
        /make a new one/,
      ],
      [
        "fatal: could not create directory of '/r/.git/worktrees/wt2': Operation not permitted",
        /another space/,
      ],
      ['error: could not write config file /r/.git/config: Operation not permitted', /git config and hooks/],
      ['mkdir: /Users/me/Library/Caches/ms-playwright/x: Operation not permitted', /playwright install/],
      ["Error: EPERM: operation not permitted, mkdir '/opt/homebrew/Cellar/x'", /install it/],
    ];
    for (const [out, want] of cases) {
      const h = agentShellHint(out, home);
      expect(h, out).toMatch(want);
      expect(h).toMatch(/^Strukt: /);
    }
    expect(agentShellHint('cat: /Users/me/.ssh/id_ed25519: Operation not permitted', home)).toContain(
      'The sandbox blocked ~/.ssh/id_ed25519.',
    );
    expect(agentShellHint('all good', home)).toBeNull();
    expect(agentShellHint('error: something else failed', home)).toBeNull();
  });

  it('sends a failed gh pr create to the open_draft_pr tool', () => {
    const home = '/Users/me';
    const out =
      'To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable.';
    const h = agentShellHint(out, home, 'gh pr create --draft --title "Yearly price" --body-file body.md');
    expect(h).toMatch(/^Strukt: gh pr create can't sign in from a space\. Call Strukt's open_draft_pr tool/);
    // Without the command, the gh hint still names the tool.
    expect(agentShellHint(out, home)).toMatch(/To open a PR, call open_draft_pr after push_branch\./);
    // Other gh commands keep the github tool hint first.
    expect(agentShellHint(out, home, 'gh pr view 12')).toMatch(/^Strukt: gh has no GitHub sign-in/);
    expect(
      agentShellHint('Creating pull request for feat-x into main', home, 'gh pr create --help'),
    ).toBeNull();
  });
});
