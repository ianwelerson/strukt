/**
 * The environment an agent's shell gets in a space: your terminal's, without its secrets (ADR
 * "agent shell like your terminal"). The editor's terminal runs your login shell, so it has your
 * PATH, locale and version managers. Agents start from the engine, which an app opened from the
 * Dock starts with almost nothing. So the engine reads your login shell's variables once and
 * sessions take them from here, after dropping anything that looks like a credential: an agent
 * could print any variable it has into its transcript.
 */

type Env = Readonly<Record<string, string | undefined>>;

/** Variables that describe one terminal window or the shell that read them, not your setup. */
const SESSION_VARS = new Set([
  '_',
  'PWD',
  'OLDPWD',
  'SHLVL',
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'TERM',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'TERM_SESSION_ID',
  'COLORTERM',
  'TMUX',
  'TMUX_PANE',
  'STY',
  'WINDOWID',
  'SECURITYSESSIONID',
  'LaunchInstanceID',
  'XPC_SERVICE_NAME',
  'XPC_FLAGS',
  'Apple_PubSub_Socket_Render',
  'SSH_AUTH_SOCK',
  'SSH_AGENT_PID',
  'SSH_CONNECTION',
  'SSH_CLIENT',
  'SSH_TTY',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'SUDO_ASKPASS',
]);

/** Prefixes Strukt, the app's runtime or another tool's session set: never taken from the shell. */
const SESSION_PREFIX = /^(STRUKT_|ELECTRON_|VSCODE_|ITERM_|__CF|CLAUDE|ANTHROPIC_|KITTY_|WEZTERM_|GHOSTTY_)/;

/** Names that hold credentials, by the words people use for them. */
const SECRET_NAME =
  /(TOKEN|SECRET|PASSW(OR)?D|PASSPHRASE|CREDENTIAL|PRIVATE|API_?KEY|ACCESS_?KEY|AUTH(?!OR)|COOKIE|SESSION_?KEY|SIGNING_?KEY|ENCRYPTION_?KEY|(^|_)PAT$|(^|_)DSN$|WEBHOOK)/i;

/** Values that are credentials whatever their name: known token shapes and URLs with a password. */
const SECRET_VALUE = [
  /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i,
  /\b(gh[opsur]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,}|xox[abpors]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,})/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

/** True when a variable from your shell may go to an agent. */
export function shellVarAllowed(name: string, value: string): boolean {
  if (SESSION_VARS.has(name) || SESSION_PREFIX.test(name)) return false;
  if (SECRET_NAME.test(name)) return false;
  return !SECRET_VALUE.some((r) => r.test(value));
}

export interface AgentShellEnvOptions {
  /** Your login shell's variables (`readLoginShellEnv`), or null when it couldn't be read. */
  shellEnv?: Env | null;
  /** The engine's own environment: its SSH agent socket when your shell sets none. */
  daemonEnv?: Env;
  /** Pass the SSH agent's socket on (ADR 0051). Default true. */
  sshAgent?: boolean;
}

/**
 * What an agent's shell gets from your terminal: your login shell's variables without its
 * credentials and per-window ones, your SSH agent's socket (your shell's, else the engine's), and
 * `GIT_TERMINAL_PROMPT=0` so a remote that wants a password fails at once instead of waiting
 * for a prompt nobody sees. Strukt's own variables (caches, markers, the agent's sign-in) go on
 * top of this.
 */
export function agentShellEnv(o: AgentShellEnvOptions = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(o.shellEnv ?? {}))
    if (value !== undefined && shellVarAllowed(name, value)) out[name] = value;
  if (o.sshAgent !== false) {
    const sock = o.shellEnv?.SSH_AUTH_SOCK?.trim() || o.daemonEnv?.SSH_AUTH_SOCK?.trim();
    if (sock && sock.startsWith('/')) out.SSH_AUTH_SOCK = sock;
  }
  out.GIT_TERMINAL_PROMPT = '0';
  return out;
}
