/**
 * Codex as Strukt knows it before it runs (D25): what it can do, its manifest, its state folder
 * (D23.4), where it reads skills (D23.5) and the CLI version Strukt drives (D25.1). Codex is
 * Apache-2.0 (checked 2 December 2026).
 */
import type { AgentCapabilities, AgentStateFolders, ProviderManifest, SkillsTarget } from '@strukt/providers';
import { CODEX_PROTOCOL } from './protocol';

export const CODEX_ID = 'codex';
export const CODEX_NAME = 'Codex';
/** The program Strukt runs, found on the PATH unless a full path is given. */
export const CODEX_COMMAND = 'codex';
/** The Keychain entry for the OpenAI API key Codex signs in with (D25.6). */
export const CODEX_KEY_SECRET = 'codex.apiKey';

/**
 * The oldest `codex` Strukt drives: the version its protocol types were checked against. An older
 * one is refused at session start, like Claude's minimum CLI (ADR 0020).
 */
export const MIN_CODEX_VERSION = '0.173.0';

/**
 * Codex's home (`~/.codex`, moved by `CODEX_HOME`): it writes sessions, logs and caches there.
 * What changes how it behaves stays read-only under the sandbox (D25.4): its config, instructions,
 * hooks, rules, skills and prompts.
 */
export const CODEX_AGENT_STATE: AgentStateFolders = {
  dirs: ['~/.codex'],
  envVar: 'CODEX_HOME',
  protected: [
    'config.toml',
    'managed_config.toml',
    'AGENTS.md',
    'AGENTS.override.md',
    'hooks',
    'hooks.json',
    'rules',
    'skills',
    'prompts',
  ],
};

/**
 * Skills (D23.5): the Skills CLI installs to Codex's folder as `codex`, and a session gets the rest
 * as extra roots (`skills/extraRoots/set`, D25.7).
 */
export const CODEX_SKILLS: SkillsTarget = {
  folder: { cliAgent: 'codex', global: '~/.agents/skills', repo: '.agents/skills' },
  roots: true,
};

/**
 * What Codex can do through Strukt. It asks before commands, file changes and wider permissions
 * over the protocol (`permissionCallback`), runs under Strukt's sandbox, reaches Strukt's tools
 * over MCP and gets the space tools, since its phases and to-dos don't reach Strukt. It runs
 * commands itself after asking (`ownCommands`), and a command Codex trusts as read-only runs
 * without asking (the D25.5 spike). Its tokens are its own, but it reports no cost, so the cost is
 * estimated from the price list (`estimatedUsage`, D25.8).
 */
export const CODEX_CAPABILITIES: AgentCapabilities = {
  preToolHook: false,
  permissionCallback: true,
  fork: true,
  mcp: true,
  subagents: false,
  effort: true,
  contextUsage: true,
  compact: true,
  sendNow: true,
  sandbox: true,
  skills: true,
  hostTools: true,
  estimatedUsage: true,
  spaceTools: true,
  ownCommands: true,
};

/** The manifest Codex registers with: experimental, never tested (ADR 0034). */
export function codexManifest(version?: string): ProviderManifest<'agent'> {
  return {
    kind: 'agent',
    id: CODEX_ID,
    displayName: CODEX_NAME,
    description: 'OpenAI’s coding agent, through its app-server',
    // A key in the Keychain. Without one, Codex uses the sign-in you made in its own CLI.
    auth: 'api_key',
    secret: CODEX_KEY_SECRET,
    tested: false,
    stability: 'experimental',
    runtime: CODEX_PROTOCOL,
    ...(version ? { version } : {}),
    agentState: CODEX_AGENT_STATE,
    skills: CODEX_SKILLS,
  };
}

/**
 * The arguments that start the app-server on stdio. With a key from the Keychain, Codex keeps
 * that sign-in in memory only (`cli_auth_credentials_store = "ephemeral"`), so the key never lands
 * in a file. It never checks for updates on its own.
 */
export function appServerArgs(withKey: boolean): string[] {
  return [
    ...(withKey ? ['-c', 'cli_auth_credentials_store="ephemeral"'] : []),
    '-c',
    'check_for_update_on_startup=false',
    'app-server',
    '--listen',
    'stdio://',
  ];
}

/** The version in Codex's user agent (`codex_cli_rs/0.173.0 (Mac OS 15.1; arm64)`), or null. */
export function versionOf(userAgent: string | undefined): string | null {
  return userAgent?.match(/(\d+)\.(\d+)\.(\d+)/)?.[0] ?? null;
}

/** Whether `version` is at least `min`, by major, minor and patch. */
export function versionAtLeast(version: string, min: string): boolean {
  const a = version.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) > (b[i] ?? 0)) return true;
    if ((a[i] ?? 0) < (b[i] ?? 0)) return false;
  }
  return true;
}
