import { API_REQUESTS_PER_MINUTE, API_TOOL, apiAuthText, apiSecretSlots } from '@strukt/shared';
import { McpConnectError, type McpConnection, type McpTool } from '../connect';
import { apiRequestLine, type ApiConfig } from './config';
import { ApiCallError, callApi, type ApiDeps } from './request';

/**
 * An API source served as its own internal MCP server (ADR 0028): one tool, `fetch`, that makes
 * the confirmed request. GET is marked read-only; any other method is left unmarked, so a
 * dashboard calls it only after you allow the exact call. Nothing here runs a process or opens
 * an MCP session: the host talks to it like any connection.
 */

/** Where an API source goes, with its secrets filled in. Never logged or stored. */
export interface ApiTarget {
  transport: 'api';
  /** The server id, for its rate cap. */
  id: string;
  /** The name people gave it, for messages. */
  name: string;
  config: ApiConfig;
  /** Secret values by slot name (`Authorization`, `X-Api-Key`, `password`). */
  secrets: Readonly<Record<string, string>>;
}

/** How one source's calls are kept under its cap and its service's `Retry-After`. */
export interface ApiLimiter {
  /** Throws when the source is over its cap or still waiting out a `Retry-After`. */
  take(id: string, name: string, requests: number): void;
  /** The service said to wait this long. */
  wait(id: string, seconds: number): void;
}

export function createApiLimiter(
  perMinute = API_REQUESTS_PER_MINUTE,
  now: () => number = Date.now,
): ApiLimiter {
  const recent = new Map<string, number[]>();
  const until = new Map<string, number>();
  return {
    take(id, name, requests) {
      const at = now();
      const wait = until.get(id);
      if (wait && at < wait)
        throw new ApiCallError(
          `${name} answered 429 Too Many Requests. Retry after ${Math.ceil((wait - at) / 1000)} s.`,
          'rate_limited',
        );
      const times = (recent.get(id) ?? []).filter((t) => t > at - 60_000);
      if (times.length + requests > perMinute)
        throw new ApiCallError(
          `${name} reached its cap of ${perMinute} requests a minute. Retry after ${Math.ceil((times[0]! + 60_000 - at) / 1000)} s.`,
          'rate_limited',
        );
      for (let i = 0; i < requests; i++) times.push(at);
      recent.set(id, times);
    },
    wait(id, seconds) {
      until.set(id, now() + seconds * 1000);
    },
  };
}

/** The one tool an API source offers, as its internal server lists it. */
export function apiToolOf(name: string, config: ApiConfig): McpTool {
  const url = new URL(config.url);
  const read = config.method === 'GET';
  return {
    name: API_TOOL,
    title: name,
    description: [
      `Calls ${config.method} ${url.host}${url.pathname} and returns its JSON${
        config.pagination.style === 'none'
          ? ''
          : `, up to ${config.maxPages} pages merged into { items, pages }`
      }.`,
      `${apiAuthText(config.auth)}. Strukt adds the sign-in itself. You never see it.`,
      read ? 'It only reads.' : `${config.method} can change things, so it asks first.`,
      config.refresh ? `Refresh every ${config.refresh} or slower.` : '',
    ]
      .filter(Boolean)
      .join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'object',
          description:
            "Plain query parameters for this call, like a date range. They're added to the source's own. The sign-in and secret parameters can't be changed.",
          additionalProperties: { type: ['string', 'number', 'boolean'] },
        },
      },
      additionalProperties: false,
    },
    annotations: read
      ? { title: name, readOnlyHint: true, destructiveHint: false, openWorldHint: true }
      : { title: name, openWorldHint: true },
  };
}

/** Builds the request's headers and query from the config and the secrets. */
function wireOf(target: ApiTarget, extraQuery: Record<string, string>) {
  const { config, secrets } = target;
  const headers: Record<string, string> = { ...config.headers };
  const query: Record<string, string> = { ...config.query, ...extraQuery };
  for (const slot of apiSecretSlots(config)) {
    const value = secrets[slot.name];
    if (!value) continue;
    if (slot.where === 'header') headers[slot.name] = `${slot.prefix ?? ''}${value}`;
    if (slot.where === 'query') query[slot.name] = value;
    if (slot.where === 'basic' && config.auth.type === 'basic')
      headers.Authorization = `Basic ${Buffer.from(`${config.auth.username}:${value}`).toString('base64')}`;
  }
  return { headers, query };
}

/** The connection for an API source: its tool list and the call. */
export function apiConnection(
  target: ApiTarget,
  deps: ApiDeps & { limiter?: ApiLimiter } = {},
): McpConnection {
  const { config, name } = target;
  const limiter = deps.limiter ?? createApiLimiter();
  const tool = apiToolOf(name, config);
  const fixed = new Set(
    [
      ...apiSecretSlots(config)
        .filter((s) => s.where === 'query')
        .map((s) => s.name),
    ].map((n) => n.toLowerCase()),
  );
  const secretValues = Object.values(target.secrets).filter(Boolean);
  if (config.auth.type === 'basic' && target.secrets.password)
    secretValues.push(Buffer.from(`${config.auth.username}:${target.secrets.password}`).toString('base64'));
  return {
    server: { name, version: '1', title: name, description: apiRequestLine(config) },
    listTools: async () => [tool],
    listResources: async () => [],
    async callTool(toolName, args, options) {
      if (toolName !== API_TOOL)
        return { isError: true, text: `${name} has one tool, ${API_TOOL}. There is no ${toolName}.` };
      const given = args.query;
      const extra: Record<string, string> = {};
      if (given !== undefined) {
        if (!given || typeof given !== 'object' || Array.isArray(given))
          return { isError: true, text: 'query must be an object of plain values.' };
        for (const [k, v] of Object.entries(given as Record<string, unknown>)) {
          if (!/^[A-Za-z0-9_.[\]-]{1,64}$/.test(k))
            return { isError: true, text: `${k} isn't a query parameter name.` };
          if (fixed.has(k.toLowerCase()))
            return { isError: true, text: `${k} is the source's secret. A call can't change it.` };
          if (!['string', 'number', 'boolean'].includes(typeof v))
            return { isError: true, text: `query.${k} must be a string, a number or true or false.` };
          extra[k] = String(v).slice(0, 2000);
        }
      }
      const wire = wireOf(target, extra);
      try {
        limiter.take(target.id, name, 1);
        const result = await callApi(
          {
            name,
            url: config.url,
            method: config.method,
            headers: wire.headers,
            query: wire.query,
            ...(config.body !== undefined ? { body: config.body } : {}),
            timeoutMs: config.timeoutMs,
            pagination: config.pagination,
            maxPages: config.maxPages,
            secrets: secretValues,
            ...(options?.signal ? { signal: options.signal } : {}),
          },
          deps,
        );
        // Each later page counts toward the cap too.
        if (result.pages > 1) {
          try {
            limiter.take(target.id, name, result.pages - 1);
          } catch {
            // Over the cap now: the next call waits.
          }
        }
        return {
          isError: false,
          text: result.text,
          ...(result.structured !== undefined ? { structured: result.structured } : {}),
        };
      } catch (error) {
        if (!(error instanceof ApiCallError)) throw error;
        if (error.kind === 'rate_limited' && error.retryAfterS !== undefined)
          limiter.wait(target.id, error.retryAfterS);
        // The key turned down: the source needs a new one, as a server that needs a sign-in.
        if (error.kind === 'auth') throw new McpConnectError(error.message, 'needs_auth');
        // Not answering: the source shows Not answering, with Check again.
        if (error.kind === 'unavailable' || error.kind === 'timeout')
          throw new McpConnectError(error.message, 'failed');
        // The service's own answer (a 404, a 429, a refused address): the tool's error.
        return { isError: true, text: error.message };
      }
    },
    readResource: async () => {
      throw new McpConnectError(`${name} has no resources.`, 'failed');
    },
    close: async () => {},
  };
}
