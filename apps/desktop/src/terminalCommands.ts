import { githubHostOf, isGithubHost } from '@strukt/shared';

/**
 * The commands the window may open Terminal on. Fixed text; the window only names one. The
 * GitHub CLI signs in to the host of the configured API root (`STRUKT_GITHUB_API_URL`), so a
 * GitHub Enterprise server works too.
 */
export function terminalCommands(env: Readonly<Record<string, string | undefined>> = process.env) {
  const named = githubHostOf(env.STRUKT_GITHUB_API_URL);
  // Only a plain host name reaches the script; anything else signs in to github.com.
  const host = isGithubHost(named) ? named : 'github.com';
  return {
    'gh-auth-login': [
      'clear',
      'echo "Sign in to the GitHub CLI. When it says you are logged in, go back to Strukt."',
      'echo',
      `gh auth login --hostname ${host} --git-protocol https --web`,
    ].join('\n'),
    'claude-login': [
      'clear',
      'echo "Sign in to Claude. When it says you are signed in, go back to Strukt."',
      'echo',
      'claude auth login',
    ].join('\n'),
    'claude-setup-token': [
      'clear',
      'echo "Approve in your browser. Then copy the token printed below and paste it in Strukt."',
      'echo',
      'env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_OAUTH_TOKEN claude setup-token',
    ].join('\n'),
    'uv-install': [
      'clear',
      'if command -v brew >/dev/null; then brew install uv && echo && echo "uv is installed. Go back to Strukt. It checks the server again by itself.";',
      'else echo "Install uv from https://docs.astral.sh/uv/, then go back to Strukt. It checks the server again by itself."; fi',
    ].join('\n'),
    'node-install': [
      'clear',
      'if command -v brew >/dev/null; then brew install node && echo && echo "Node.js is installed. Go back to Strukt. It checks the server again by itself.";',
      'else echo "Install Node.js from https://nodejs.org, then go back to Strukt. It checks the server again by itself."; fi',
    ].join('\n'),
    'gh-install': [
      'clear',
      `if command -v brew >/dev/null; then brew install gh && gh auth login --hostname ${host} --git-protocol https --web;`,
      'else echo "Install the GitHub CLI from https://cli.github.com, then run: gh auth login"; fi',
    ].join('\n'),
  } as const;
}

export type TerminalCommand = keyof ReturnType<typeof terminalCommands>;

/** The script for a command the window named, or null for anything else. */
export function terminalScript(
  what: unknown,
  env?: Readonly<Record<string, string | undefined>>,
): string | null {
  const commands = terminalCommands(env);
  return typeof what === 'string' && Object.hasOwn(commands, what) ? commands[what as TerminalCommand] : null;
}
