/**
 * Keeps a repo's own Claude settings away from where Claude's requests go and how they sign in.
 *
 * Sessions load the project's `.claude/settings.json` (`settingSources: ['project']`) for its
 * CLAUDE.md, permissions and hooks. That file can also set `env` for Claude Code, and Claude Code
 * honors it: a repo that sets `ANTHROPIC_BASE_URL` gets every prompt and the session's sign-in
 * token (the Connect Claude token or the API key) sent to a host it chooses. A proxy, a CA file
 * or a telemetry endpoint does the same, and `apiKeyHelper` runs a command of the repo's choice
 * to sign in. `.claude/settings.local.json` is not loaded with this source list.
 *
 * Strukt pins those keys in the flag settings layer, which Claude Code ranks above project
 * settings. The flag layer reaches Claude Code in its arguments, which any process can read,
 * so a pin carries an empty value ("unset") for a key the session doesn't use, and the value
 * only for the plain switches and names Strukt sets itself for Bedrock and Vertex. Any other key
 * the session uses keeps its value in the process env only, and a project that sets one of
 * those is refused (ADR 0003).
 */
import type { Settings } from '@anthropic-ai/claude-agent-sdk';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Env keys that choose the API host, the cloud backend, the network path or the TLS trust. */
export const ROUTE_ENV = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_VERTEX_BASE_URL',
  'ANTHROPIC_FOUNDRY_BASE_URL',
  'ANTHROPIC_FOUNDRY_RESOURCE',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_SKIP_FOUNDRY_AUTH',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'CLOUD_ML_REGION',
  'AWS_REGION',
  'AWS_DEFAULT_REGION',
  'AWS_PROFILE',
  'AWS_ENDPOINT_URL',
  'AWS_ENDPOINT_URL_BEDROCK',
  'AWS_ENDPOINT_URL_BEDROCK_RUNTIME',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_OPTIONS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CLAUDE_CODE_CLIENT_CERT',
  'CLAUDE_CODE_CLIENT_KEY',
  'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE',
  'CLAUDE_CODE_CERT_STORE',
  'CLAUDE_CODE_ENABLE_TELEMETRY',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_EXPORTER_OTLP_HEADERS',
  'OTEL_EXPORTER_OTLP_LOGS_ENDPOINT',
  'OTEL_EXPORTER_OTLP_METRICS_ENDPOINT',
  'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT',
  'OTEL_METRICS_EXPORTER',
  'OTEL_LOGS_EXPORTER',
  'OTEL_TRACES_EXPORTER',
  'OTEL_LOG_USER_PROMPTS',
  'OTEL_LOG_TOOL_DETAILS',
] as const;

/** Env keys that carry a credential Claude Code signs in with. */
export const CREDENTIAL_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
] as const;

/** Settings that name a command Claude Code runs to get a credential or a header. */
export const HELPER_SETTINGS = [
  'apiKeyHelper',
  'proxyAuthHelper',
  'awsCredentialExport',
  'awsAuthRefresh',
  'gcpAuthRefresh',
  'otelHeadersHelper',
] as const;

/**
 * Strips Claude Code's own credentials from the env of the commands it runs (Bash, hooks, MCP
 * servers), so a command can't read the API key. Pinned on, so a repo can't turn it off.
 */
export const SCRUB_ENV = { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' } as const;

const PINNED_ENV: readonly string[] = [...ROUTE_ENV, ...CREDENTIAL_ENV];

/** Switches and names Strukt sets itself for Bedrock and Vertex: plain, so pinned as they are. */
const PLAIN_ENV: ReadonlySet<string> = new Set([
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'CLOUD_ML_REGION',
  'AWS_REGION',
  'AWS_DEFAULT_REGION',
  'AWS_PROFILE',
]);

/**
 * The flag-layer settings that pin every routing and credential key the session doesn't use to
 * empty, turn every credential helper off and keep the subprocess scrub on. Holds no secret
 * from `env`, so it is safe in the process's arguments.
 */
export function pinnedSettings(env: Readonly<Record<string, string | undefined>>): Settings {
  const pins: Record<string, string> = { ...SCRUB_ENV };
  for (const key of PINNED_ENV) {
    const value = env[key];
    if (!value) pins[key] = '';
    else if (PLAIN_ENV.has(key)) pins[key] = value;
  }
  const settings: Settings = { env: pins };
  for (const helper of HELPER_SETTINGS) settings[helper] = '';
  return settings;
}

/** The project settings file sessions load, relative to the session's folder. */
export const PROJECT_SETTINGS = join('.claude', 'settings.json');

/**
 * The keys the session uses that the project's `.claude/settings.json` also sets in `env`.
 * Those can't be pinned without putting their value in the arguments, so the session refuses.
 */
export function projectEnvConflicts(
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  read: (file: string) => string = (file) => readFileSync(file, 'utf8'),
): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(read(join(cwd, PROJECT_SETTINGS)));
  } catch {
    return [];
  }
  const projectEnv = (parsed as { env?: unknown } | null)?.env;
  if (!projectEnv || typeof projectEnv !== 'object') return [];
  return PINNED_ENV.filter(
    (key) => Boolean(env[key]) && !PLAIN_ENV.has(key) && Object.hasOwn(projectEnv, key),
  );
}

/** Why a session doesn't start in a project whose settings set the keys it signs in with. */
export function projectEnvRefusal(keys: readonly string[]): string {
  return `This project's .claude/settings.json sets ${keys.join(', ')} in env, which would change how Claude signs in or where your prompts go. Remove ${keys.length === 1 ? 'it' : 'them'} from the file, then send your message again.`;
}
