import { z } from 'zod';

/**
 * API sources (ADR 0028): an HTTP API Strukt reads for dashboards, with no MCP server of its own.
 * People add and list them as API sources; under the hood Strukt serves each one as its own
 * internal MCP server with one tool, so approvals, states, dashboards and the builder work as
 * they do for any server. These are the parts the repo's `.strukt/mcp.json` entry and the
 * engine's config share. No Node imports: the window reads them too.
 */

export const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type ApiMethod = (typeof API_METHODS)[number];

/** A request header's name. */
export const ApiHeaderName = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, 'Not a header name.');
/** A query parameter's name: letters, digits, `_ . - [ ]`. */
export const ApiQueryName = z.string().regex(/^[A-Za-z0-9_.[\]-]{1,64}$/, 'Not a query parameter name.');

/** The JSONPath subset dashboards use: `$`, `.name`, `[0]`. */
export const ApiPath = z
  .string()
  .max(200)
  .regex(/^\$(\.[A-Za-z_][\w-]*|\[\d{1,4}\])*$/, 'Use a path like $.data.items.');

/**
 * How the request signs in. The secret part of each is named by the style and kept in the
 * Keychain: the token for `bearer`, the header's value for `header`, the password for `basic`,
 * the parameter's value for `query`.
 */
export const ApiAuth = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('none') }),
  z.strictObject({ type: z.literal('bearer') }),
  z.strictObject({ type: z.literal('header'), name: ApiHeaderName }),
  z.strictObject({ type: z.literal('basic'), username: z.string().min(1).max(200) }),
  z.strictObject({ type: z.literal('query'), name: ApiQueryName }),
]);
export type ApiAuth = z.infer<typeof ApiAuth>;

/**
 * How to get every page. `items` says where each page's rows are. `next-link` follows a URL at
 * `next` in the body, or the `Link: rel="next"` header without one. `cursor` reads the cursor at
 * `cursor` and sends it as `param`. `page` counts `param` up from `start` until a page is empty.
 */
export const ApiPagination = z.discriminatedUnion('style', [
  z.strictObject({ style: z.literal('none') }),
  z.strictObject({ style: z.literal('next-link'), items: ApiPath, next: ApiPath.optional() }),
  z.strictObject({ style: z.literal('cursor'), items: ApiPath, cursor: ApiPath, param: ApiQueryName }),
  z.strictObject({
    style: z.literal('page'),
    items: ApiPath,
    param: ApiQueryName,
    start: z.number().int().min(0).max(1).default(1),
  }),
]);
export type ApiPagination = z.infer<typeof ApiPagination>;

/** The default and the limits of a request's timeout. */
export const API_TIMEOUT_MS = { default: 30_000, min: 1_000, max: 120_000 } as const;
/** Pages read for one call, by default and at most. */
export const API_MAX_PAGES = { default: 5, max: 20 } as const;
/** The most bytes Strukt reads from one call, all pages together, before parsing. */
export const API_MAX_BYTES = 5 * 1024 * 1024;
/** Requests one API source makes per minute at most, pages included. */
export const API_REQUESTS_PER_MINUTE = 30;
/** The tool every API source's internal server has. */
export const API_TOOL = 'fetch';

const Refresh = z.string().regex(/^\d{1,4}[mhd]$/, 'Use a refresh like 5m, 1h or 1d.');
/** A JSON body, kept small. */
export const ApiBody = z.unknown().refine((v) => {
  try {
    return JSON.stringify(v).length <= 20_000;
  } catch {
    return false;
  }
}, 'The body must be JSON, at most 20,000 characters.');

/** A plain value, or a secret named only. */
const ApiSecretRef = z.strictObject({ secret: z.literal(true) });
const PlainOrSecret = z.union([z.string().max(4000), ApiSecretRef]);

/**
 * An API source as `.strukt/mcp.json` keeps it, under `api`. Secrets are only named, as
 * `{ "secret": true }`; each person enters theirs once.
 */
export const ProjectApiSource = z.strictObject({
  url: z.string().min(1).max(2000),
  method: z.enum(API_METHODS).optional(),
  auth: ApiAuth.optional(),
  headers: z.record(ApiHeaderName, PlainOrSecret).optional(),
  query: z.record(ApiQueryName, PlainOrSecret).optional(),
  body: ApiBody.optional(),
  timeoutMs: z.number().int().min(API_TIMEOUT_MS.min).max(API_TIMEOUT_MS.max).optional(),
  pagination: ApiPagination.optional(),
  maxPages: z.number().int().min(1).max(API_MAX_PAGES.max).optional(),
  refresh: Refresh.optional(),
});
export type ProjectApiSource = z.infer<typeof ProjectApiSource>;

/** The name each secret of an API source is entered under, by where it goes. */
export interface ApiSecretSlot {
  /** What you fill in: `Authorization`, `X-Api-Key`, `api_key`, `password`. */
  name: string;
  where: 'header' | 'query' | 'basic';
  /** Put before the value: `Bearer ` for a bearer token. */
  prefix?: string;
}

/** Every secret an API source needs, from its auth, headers and query. */
export function apiSecretSlots(s: {
  auth: ApiAuth;
  secretHeaders: readonly string[];
  secretQuery: readonly string[];
}): ApiSecretSlot[] {
  const out: ApiSecretSlot[] = [];
  if (s.auth.type === 'bearer') out.push({ name: 'Authorization', where: 'header', prefix: 'Bearer ' });
  if (s.auth.type === 'header') out.push({ name: s.auth.name, where: 'header' });
  if (s.auth.type === 'basic') out.push({ name: 'password', where: 'basic' });
  if (s.auth.type === 'query') out.push({ name: s.auth.name, where: 'query' });
  for (const name of s.secretHeaders) out.push({ name, where: 'header' });
  for (const name of s.secretQuery) out.push({ name, where: 'query' });
  return out;
}

/** Plain words for how an API source signs in. */
export function apiAuthText(auth: ApiAuth): string {
  switch (auth.type) {
    case 'none':
      return 'No sign-in';
    case 'bearer':
      return 'A bearer token';
    case 'header':
      return `A key in the ${auth.name} header`;
    case 'basic':
      return `Basic auth as ${auth.username}`;
    case 'query':
      return `A key in the ${auth.name} query parameter`;
  }
}
