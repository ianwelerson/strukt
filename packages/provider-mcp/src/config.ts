import type { McpServerSpec } from '@strukt/providers';
import { apiSecretSlots, ProjectMcpServer, type SecretRef } from '@strukt/shared';
import { ApiConfig, apiRequestLine, apiSecretName } from './api/config';
import { z } from 'zod';

/**
 * An MCP server's config: the exact program and arguments, or the URL, that you confirm before
 * it runs. Secrets are only named here; their values go to the Keychain.
 */

/** A server's id: a slug, also its name for agents (`mcp__<id>__<tool>`). */
export const SERVER_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const ServerId = z.string().regex(SERVER_ID, 'Use lowercase letters, numbers and dashes.');

/**
 * Ids no server you add may take: `strukt` is Strukt's own tool server, whose tools the agent
 * guard runs without asking (D19.4). A server called that would get the same pass.
 */
export const RESERVED_SERVER_IDS: ReadonlySet<string> = new Set(['strukt']);
export const isReservedServerId = (id: string): boolean => RESERVED_SERVER_IDS.has(id);

const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'Not a variable name.');
const HeaderName = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, 'Not a header name.');
// One argument, passed as is (no shell): no control characters.
const Arg = z
  .string()
  .max(2000)
  // eslint-disable-next-line no-control-regex
  .refine((a) => !/[\u0000-\u001f]/.test(a), 'Arguments can’t hold control characters.');

/** A program name (`npx`, `uvx`, `docker`) or an absolute path, without spaces or quotes. */
const Command = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_./@+-]+$/, 'Give a program name or a path without spaces.');

const isLocal = (u: URL) => ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);

const Url = z
  .string()
  .max(2000)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === 'https:' || (u.protocol === 'http:' && isLocal(u));
    } catch {
      return false;
    }
  }, 'Use an https address (http only on this Mac).');

export const StdioConfig = z
  .object({
    transport: z.literal('stdio'),
    command: Command,
    args: z.array(Arg).max(64).default([]),
    /** Plain values (hosts, options). */
    env: z.record(EnvName, z.string().max(4000)).default({}),
    /** Variables whose values are secrets, saved in the Keychain. */
    secretEnv: z.array(EnvName).max(32).default([]),
  })
  .strict();

export const RemoteConfig = z
  .object({
    transport: z.enum(['http', 'sse']),
    url: Url,
    headers: z.record(HeaderName, z.string().max(4000)).default({}),
    /** Headers whose values are secrets (an Authorization token), saved in the Keychain. */
    secretHeaders: z
      .array(z.object({ name: HeaderName, prefix: z.string().max(20).optional() }).strict())
      .max(16)
      .default([]),
    /** Signs in through the browser (OAuth with a Client ID Metadata Document); tokens go to the Keychain. */
    oauth: z.boolean().default(false),
  })
  .strict();

/** An API source (ADR 0028) is a third kind: Strukt serves it as its own internal server. */
export const ServerConfig = z.union([StdioConfig, RemoteConfig, ApiConfig]);
export type ServerConfig = z.infer<typeof ServerConfig>;
export type ServerConfigInput = z.input<typeof ServerConfig>;

/** The Keychain entry for one of a server's secrets. */
export const secretName = (serverId: string, name: string, header = false): string =>
  `mcp.${serverId}.${header ? 'header.' : ''}${name}`;

/** Every secret a server needs, by the name you fill in (variable or header). */
export function secretsOf(
  serverId: string,
  config: ServerConfig,
): { name: string; secret: string; prefix?: string }[] {
  // An API source's prefix (Bearer) goes on when it sends, so what you paste is kept bare.
  if (config.transport === 'api')
    return apiSecretSlots(config).map((slot) => ({
      name: slot.name,
      secret: apiSecretName(serverId, slot),
      ...(slot.prefix ? { prefix: slot.prefix } : {}),
    }));
  return config.transport === 'stdio'
    ? config.secretEnv.map((name) => ({ name, secret: secretName(serverId, name) }))
    : config.secretHeaders.map((h) => ({
        name: h.name,
        secret: secretName(serverId, h.name, true),
        ...(h.prefix ? { prefix: h.prefix } : {}),
      }));
}

/**
 * The value to keep for a secret header: what you pasted, without the prefix Strukt puts back
 * (`Bearer abc` for an `Authorization` with `Bearer `), so the header never reads `Bearer Bearer`.
 */
export function secretValueFor(value: string, prefix: string | undefined): string {
  const v = value.trim();
  const p = prefix?.trim();
  if (p && v.toLowerCase().startsWith(`${p.toLowerCase()} `)) return v.slice(p.length).trim();
  return v;
}

/** The prefix an `Authorization` header gets when none is given. */
export const defaultPrefixFor = (header: string): string | undefined =>
  header.toLowerCase() === 'authorization' ? 'Bearer ' : undefined;

const quoteArg = (a: string) => (/^[A-Za-z0-9_./@:=+,-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

/** The exact command line (or URL) you confirm before a server runs. */
export function commandLine(config: ServerConfig): string {
  if (config.transport === 'api') return apiRequestLine(config);
  if (config.transport !== 'stdio') return config.url;
  return [config.command, ...config.args].map(quoteArg).join(' ');
}

/** How an agent session gets the server: secrets as Keychain names, read at start. */
export function agentSpec(serverId: string, config: ServerConfig): McpServerSpec {
  // API sources never reach an agent session: their keys stay in Strukt, and agents read their
  // data through dashboards (ADR 0028).
  if (config.transport === 'api')
    throw new Error(`${serverId} is an API source. Agent sessions don't get API sources.`);
  if (config.transport === 'stdio')
    return {
      transport: 'stdio',
      command: config.command,
      args: config.args,
      env: { ...config.env, STRUKT_PROCESS: 'mcp' },
      secretEnv: Object.fromEntries(config.secretEnv.map((v) => [v, secretName(serverId, v)])),
    };
  return {
    transport: config.transport,
    url: config.url,
    headers: config.headers,
    secretHeaders: Object.fromEntries([
      ...config.secretHeaders.map((h) => [
        h.name,
        { secret: secretName(serverId, h.name, true), ...(h.prefix ? { prefix: h.prefix } : {}) },
      ]),
      // After an OAuth sign-in, the access token is kept for sessions under this name too.
      ...(config.oauth
        ? [['Authorization', { secret: oauthAccessSecret(serverId), prefix: 'Bearer ' }] as const]
        : []),
    ]),
  };
}

/** The Keychain entry for a server's OAuth client and tokens (base64url JSON). */
export const oauthSecret = (serverId: string): string => `mcp.${serverId}.oauth`;
/** The access token alone, for agent sessions that connect to the server themselves. */
export const oauthAccessSecret = (serverId: string): string => `mcp.${serverId}.oauth-access`;

/** A server's config from its entry in a repo's `.strukt/mcp.json` (secrets only named there). */
export function configFromRepo(entry: ProjectMcpServer): ServerConfig {
  const secretNames = (v: Record<string, string | SecretRef> | undefined) =>
    Object.entries(v ?? {}).filter((e): e is [string, SecretRef] => typeof e[1] !== 'string');
  const plain = (v: Record<string, string | SecretRef> | undefined) =>
    Object.fromEntries(
      Object.entries(v ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  if (entry.api) {
    const a = entry.api;
    return ServerConfig.parse({
      transport: 'api',
      url: a.url,
      ...(a.method ? { method: a.method } : {}),
      ...(a.auth ? { auth: a.auth } : {}),
      headers: plain(a.headers),
      secretHeaders: secretNames(a.headers).map(([k]) => k),
      query: plain(a.query),
      secretQuery: secretNames(a.query).map(([k]) => k),
      ...(a.body !== undefined ? { body: a.body } : {}),
      ...(a.timeoutMs ? { timeoutMs: a.timeoutMs } : {}),
      ...(a.pagination ? { pagination: a.pagination } : {}),
      ...(a.maxPages ? { maxPages: a.maxPages } : {}),
      ...(a.refresh ? { refresh: a.refresh } : {}),
    });
  }
  if (entry.command)
    return ServerConfig.parse({
      transport: 'stdio',
      command: entry.command,
      args: entry.args ?? [],
      env: plain(entry.env),
      secretEnv: secretNames(entry.env).map(([k]) => k),
    });
  return ServerConfig.parse({
    transport: entry.transport ?? 'http',
    url: entry.url,
    headers: plain(entry.headers),
    secretHeaders: secretNames(entry.headers).map(([name, s]) => ({
      name,
      ...(s.prefix ? { prefix: s.prefix } : {}),
    })),
    oauth: entry.auth === 'oauth',
  });
}

/** The entry for a repo's `.strukt/mcp.json`: the same server with its secrets only named. */
export function repoEntryOf(
  config: ServerConfig,
  extra: { title?: string; registryName?: string; projects?: string[] } = {},
): ProjectMcpServer {
  const named = (names: { name: string; prefix?: string }[]) =>
    Object.fromEntries(
      names.map((n) => [n.name, { secret: true as const, ...(n.prefix ? { prefix: n.prefix } : {}) }]),
    );
  const base = {
    ...(extra.title ? { title: extra.title } : {}),
    ...(extra.registryName ? { registryName: extra.registryName } : {}),
    ...(extra.projects?.length ? { projects: extra.projects } : {}),
  };
  if (config.transport === 'api') {
    const secret = (names: readonly string[]) =>
      Object.fromEntries(names.map((n) => [n, { secret: true as const }]));
    const headers = { ...config.headers, ...secret(config.secretHeaders) };
    const query = { ...config.query, ...secret(config.secretQuery) };
    return ProjectMcpServer.parse({
      ...base,
      api: {
        url: config.url,
        method: config.method,
        ...(config.auth.type !== 'none' ? { auth: config.auth } : {}),
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(Object.keys(query).length ? { query } : {}),
        ...(config.body !== undefined ? { body: config.body } : {}),
        timeoutMs: config.timeoutMs,
        ...(config.pagination.style !== 'none'
          ? { pagination: config.pagination, maxPages: config.maxPages }
          : {}),
        ...(config.refresh ? { refresh: config.refresh } : {}),
      },
    });
  }
  if (config.transport === 'stdio')
    return ProjectMcpServer.parse({
      ...base,
      command: config.command,
      ...(config.args.length ? { args: config.args } : {}),
      ...(Object.keys(config.env).length || config.secretEnv.length
        ? { env: { ...config.env, ...named(config.secretEnv.map((name) => ({ name }))) } }
        : {}),
    });
  return ProjectMcpServer.parse({
    ...base,
    url: config.url,
    ...(config.transport === 'sse' ? { transport: 'sse' } : {}),
    ...(Object.keys(config.headers).length || config.secretHeaders.length
      ? { headers: { ...config.headers, ...named(config.secretHeaders) } }
      : {}),
    ...(config.oauth ? { auth: 'oauth' } : {}),
  });
}

/** A slug for a new server from its name (`io.github.acme/jira-mcp` → `jira-mcp`). */
export function slugFor(name: string): string {
  const base = name.split('/').pop() ?? name;
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^[^a-z]+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return !slug ? 'server' : isReservedServerId(slug) ? `${slug}-server` : slug;
}
