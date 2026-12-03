/**
 * The release checks for every tested service, with credentials from the environment first and
 * then the Keychain. Nothing is read from files.
 */
import { envSecrets, firstOf, SECRET_NAMES, type Fetch, type SecretSource } from '@strukt/providers';
import { SERVICE_CHECK_IDS, type ServiceCheckId } from '@strukt/shared';
import { claudeCheck } from './claude';
import { claudeAcpCheck } from './claudeAcp';
import { claudeCliCheck } from './claudeCli';
import { codexCheck } from './codex';
import { generatorCheck, type GeneratorCheckOptions } from './generators';
import { githubCheck } from './github';
import { linearCheck } from './linear';
import { linearMcpCheck, type TrackerEngine } from './linearMcp';
import type { Redactor, ServiceCheck } from './run';

/** Environment variables each secret can come from, in order. */
export const ENV_SECRETS: Record<string, readonly string[]> = {
  [SECRET_NAMES.anthropicApiKey]: ['ANTHROPIC_API_KEY'],
  [SECRET_NAMES.claudeOauthToken]: ['CLAUDE_CODE_OAUTH_TOKEN'],
  [SECRET_NAMES.githubToken]: ['GITHUB_TOKEN', 'GH_TOKEN'],
  [SECRET_NAMES.linearApiKey]: ['LINEAR_API_KEY'],
  // Text generators (D24.5).
  'generator.openai.apiKey': ['OPENAI_API_KEY'],
  'generator.openrouter.apiKey': ['OPENROUTER_API_KEY'],
  'generator.openai-compatible.apiKey': ['STRUKT_CHECK_OPENAI_COMPATIBLE_KEY'],
  // Codex (D25.9): the key of the account the owner lends.
  'codex.apiKey': ['OPENAI_API_KEY'],
};

/** Environment variables that name what the write steps may touch. */
export const TARGET_VARS = {
  githubRepo: 'STRUKT_CHECK_GITHUB_REPO',
  linearIssue: 'STRUKT_CHECK_LINEAR_ISSUE',
  /** An issue assigned to you that the Linear through MCP check may change and put back. */
  linearMcpIssue: 'STRUKT_CHECK_LINEAR_MCP_ISSUE',
  /** A PR any check run may read (never write to): a link or owner/name#12. */
  githubPr: 'STRUKT_CHECK_GITHUB_PR',
  /** The Claude ACP adapter's command or its dist/index.js, when it isn't on the PATH. */
  claudeAcp: 'STRUKT_CHECK_CLAUDE_ACP',
  /** The Codex CLI's full path, when it isn't on the PATH. */
  codex: 'STRUKT_CHECK_CODEX',
  /** `1`: check Codex with the sign-in its own CLI keeps instead of a key. */
  codexSignedIn: 'STRUKT_CHECK_CODEX_SIGNED_IN',
  /** The model the Codex check's turns use. */
  codexModel: 'STRUKT_CHECK_CODEX_MODEL',
} as const;

/** The secrets checks read: each variable in ENV_SECRETS, then `fallback` (the Keychain). */
export function checkSecrets(
  env: Readonly<Record<string, string | undefined>>,
  fallback?: SecretSource,
): SecretSource {
  const depth = Math.max(...Object.values(ENV_SECRETS).map((v) => v.length));
  const fromEnv = Array.from({ length: depth }, (_, i) =>
    envSecrets(
      env,
      Object.fromEntries(
        Object.entries(ENV_SECRETS).flatMap(([name, vars]) => (vars[i] ? [[name, vars[i]]] : [])),
      ),
    ),
  );
  return firstOf(...fromEnv, ...(fallback ? [fallback] : []));
}

export interface ChecksOptions {
  env: Readonly<Record<string, string | undefined>>;
  /** The Keychain, read after the environment. */
  keychain?: SecretSource;
  redactor: Redactor;
  /**
   * The running engine, for checks that run inside it (Linear through MCP). Without it, or when
   * it resolves to null, those checks are not checked.
   */
  engine?: () => Promise<TrackerEngine | null>;
  /** Only these checks. Default: all. */
  only?: readonly ServiceCheckId[];
  /**
   * Saves the Claude checks' message streams as replay fixtures (D22.2), redacted. Off unless
   * asked for (`--record-replays`): it is the owner's call to commit a real stream.
   */
  replays?: (id: 'claude' | 'claude-cli', ndjson: string) => void;
  /** How the text generator checks reach their endpoints (tests pass a fake). */
  fetch?: Fetch;
}

export function serviceChecks(options: ChecksOptions): ServiceCheck[] {
  const secrets = options.redactor.watch(checkSecrets(options.env, options.keychain));
  const replays = options.replays;
  /** A text generator's check, with its address and model from STRUKT_CHECK_<ID>_URL and _MODEL. */
  const generator = (id: GeneratorCheckOptions['id']) => {
    const env = id.toUpperCase().replace(/-/g, '_');
    return generatorCheck({
      id,
      secrets,
      ...optional('baseUrl', options.env[`STRUKT_CHECK_${env}_URL`]),
      ...optional('model', options.env[`STRUKT_CHECK_${env}_MODEL`]),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  };
  const all: Record<ServiceCheckId, () => ServiceCheck> = {
    claude: () =>
      claudeCheck({ secrets, ...(replays ? { onReplay: (t: string) => replays('claude', t) } : {}) }),
    'claude-cli': () =>
      claudeCliCheck({
        secrets,
        path: options.env.PATH ?? '',
        ...(replays ? { onReplay: (t: string) => replays('claude-cli', t) } : {}),
      }),
    'claude-acp': () =>
      claudeAcpCheck({
        secrets,
        path: options.env.PATH ?? '',
        ...optional('command', options.env[TARGET_VARS.claudeAcp]),
      }),
    codex: () =>
      codexCheck({
        secrets,
        path: options.env.PATH ?? '',
        ownSignIn: options.env[TARGET_VARS.codexSignedIn] === '1',
        ...optional('command', options.env[TARGET_VARS.codex]),
        ...optional('model', options.env[TARGET_VARS.codexModel]),
      }),
    github: () =>
      githubCheck({
        secrets,
        ...optional('repo', options.env[TARGET_VARS.githubRepo]),
        ...optional('pr', options.env[TARGET_VARS.githubPr]),
      }),
    openai: () => generator('openai'),
    openrouter: () => generator('openrouter'),
    ollama: () => generator('ollama'),
    'lm-studio': () => generator('lm-studio'),
    'openai-compatible': () => generator('openai-compatible'),
    linear: () => linearCheck({ secrets, ...optional('issue', options.env[TARGET_VARS.linearIssue]) }),
    'linear-mcp': () =>
      linearMcpCheck({
        engine: options.engine ?? (async () => null),
        ...optional('issue', options.env[TARGET_VARS.linearMcpIssue]),
      }),
  };
  return SERVICE_CHECK_IDS.filter((id) => !options.only || options.only.includes(id)).map((id) => all[id]());
}

const optional = <K extends string>(key: K, value: string | undefined) =>
  (value?.trim() ? { [key]: value.trim() } : {}) as Partial<Record<K, string>>;
