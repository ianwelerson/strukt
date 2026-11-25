import {
  API_MAX_PAGES,
  API_TIMEOUT_MS,
  ApiAuth,
  ApiBody,
  ApiHeaderName,
  ApiPagination,
  ApiQueryName,
  apiSecretSlots,
  API_METHODS,
  checkUrl,
  looksSecret,
  type ApiSecretSlot,
} from '@strukt/shared';
import { z } from 'zod';

/**
 * An API source's config as the host keeps it (ADR 0028): the exact request you confirmed, with
 * its secrets only named. Values go to the Keychain, one entry per secret.
 */
export const ApiConfig = z
  .strictObject({
    transport: z.literal('api'),
    url: z
      .string()
      .min(1)
      .max(2000)
      .refine((v) => {
        try {
          checkUrl(v);
          return true;
        } catch {
          return false;
        }
      }, 'Use an http or https address without a user name or password.'),
    method: z.enum(API_METHODS).default('GET'),
    auth: ApiAuth.default({ type: 'none' }),
    /** Plain headers sent as they are. */
    headers: z.record(ApiHeaderName, z.string().max(4000)).default({}),
    /** Headers whose values are secrets. */
    secretHeaders: z.array(ApiHeaderName).max(16).default([]),
    /** Plain query parameters, added to the address's own. */
    query: z.record(ApiQueryName, z.string().max(2000)).default({}),
    /** Query parameters whose values are secrets. */
    secretQuery: z.array(ApiQueryName).max(16).default([]),
    /** A JSON body, for methods that take one. */
    body: ApiBody.optional(),
    timeoutMs: z
      .number()
      .int()
      .min(API_TIMEOUT_MS.min)
      .max(API_TIMEOUT_MS.max)
      .default(API_TIMEOUT_MS.default),
    pagination: ApiPagination.default({ style: 'none' }),
    maxPages: z.number().int().min(1).max(API_MAX_PAGES.max).default(API_MAX_PAGES.default),
    /** How often dashboards built on it refresh by default, like 15m. */
    refresh: z
      .string()
      .regex(/^\d{1,4}[mhd]$/)
      .optional(),
  })
  .superRefine((c, ctx) => {
    if (c.method === 'GET' && c.body !== undefined)
      ctx.addIssue({ code: 'custom', path: ['body'], message: 'A GET request takes no body.' });
    const names = apiSecretSlots(c).map((s) => s.name.toLowerCase());
    const twice = names.find((n, i) => names.indexOf(n) !== i);
    if (twice)
      ctx.addIssue({ code: 'custom', message: `${twice} is named twice. Give each secret its own name.` });
    for (const [name, value] of Object.entries(c.headers))
      if (looksSecret(name, value))
        ctx.addIssue({
          code: 'custom',
          path: ['headers', name],
          message: `${name} looks like a secret. Mark it secret so it goes to your Keychain.`,
        });
    for (const [name, value] of Object.entries(c.query))
      if (looksSecret(name, value))
        ctx.addIssue({
          code: 'custom',
          path: ['query', name],
          message: `${name} looks like a secret. Mark it secret so it goes to your Keychain.`,
        });
    try {
      for (const [name, value] of new URL(c.url).searchParams)
        if (looksSecret(name, value))
          ctx.addIssue({
            code: 'custom',
            path: ['url'],
            message: `The address's ${name} looks like a secret. Add it as a secret query parameter instead.`,
          });
    } catch {
      // The url's own check says so.
    }
    const plain = new Set(Object.keys(c.headers).map((h) => h.toLowerCase()));
    for (const s of apiSecretSlots(c))
      if (s.where === 'header' && plain.has(s.name.toLowerCase()))
        ctx.addIssue({
          code: 'custom',
          path: ['headers', s.name],
          message: `${s.name} is both a plain and a secret header. Keep one.`,
        });
  });
export type ApiConfig = z.infer<typeof ApiConfig>;

/** The Keychain entry for one of an API source's secrets. */
export function apiSecretName(serverId: string, slot: ApiSecretSlot): string {
  if (slot.where === 'header') return `mcp.${serverId}.header.${slot.name}`;
  if (slot.where === 'query') return `mcp.${serverId}.query.${slot.name}`;
  return `mcp.${serverId}.basic.password`;
}

/** What you confirm before an API source is called: the method, the address and its query. */
export function apiRequestLine(config: ApiConfig): string {
  const url = new URL(config.url);
  for (const [k, v] of Object.entries(config.query)) url.searchParams.set(k, v);
  const secretQuery = apiSecretSlots(config).filter((s) => s.where === 'query');
  let line = url.toString();
  for (const s of secretQuery)
    line += `${line.includes('?') ? '&' : '?'}${encodeURIComponent(s.name)}=<secret>`;
  return `${config.method} ${line}`;
}
