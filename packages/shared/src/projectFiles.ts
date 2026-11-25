import { z } from 'zod';
import { ProjectApiSource } from './apiSource';

/**
 * The shapes of the committed files in a repo's `.strukt/` (ADR 0015) and the rule that keeps
 * runtime data out of them. No Node imports: the window reads these types too.
 */

/** A server's key in `mcp.json`: also its name for agents (`mcp__<id>__<tool>`). */
export const MCP_SERVER_KEY = /^[a-z][a-z0-9-]{0,39}$/;
/** An app's name in `apps/<app>.json`. */
export const APP_KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'Not a variable name.');
const HeaderName = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, 'Not a header name.');

/** A secret named, never its value: each person enters it once and it goes to their Keychain. */
export const SecretRef = z
  .object({
    secret: z.literal(true),
    /** Put before the value in a header (`Bearer `). */
    prefix: z.string().max(20).optional(),
  })
  .strict();
export type SecretRef = z.infer<typeof SecretRef>;

const NAME_LOOKS_SECRET = /(token|secret|passw(or)?d|api[_-]?key|private[_-]?key|auth|credential)/i;
const VALUE_LOOKS_SECRET = [
  /^(sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/,
  /^(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /^github_pat_/,
  /^xox[abposr]-/,
  /^glpat-/,
  /^AKIA[0-9A-Z]{16}$/,
  /^Bearer\s+\S{8,}/i,
  /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /^[A-Za-z0-9_\-+/=]{40,}$/,
];

/**
 * Whether a plain value in a committed file looks like a secret: by its name (`API_KEY`,
 * `Authorization`) or by its shape (known token prefixes, long random strings).
 */
export function looksSecret(name: string, value: string): boolean {
  if (!value.trim()) return false;
  if (NAME_LOOKS_SECRET.test(name)) return true;
  return VALUE_LOOKS_SECRET.some((re) => re.test(value.trim()));
}

const PlainOrSecret = z.union([z.string().max(4000), SecretRef]);

/** Whether a JSON body holds a value that looks like a secret, by its key or its shape. */
function bodyLooksSecret(v: unknown, key = ''): boolean {
  if (typeof v === 'string') return looksSecret(key, v);
  if (Array.isArray(v)) return v.some((x) => bodyLooksSecret(x, key));
  if (v && typeof v === 'object')
    return Object.entries(v as Record<string, unknown>).some(([k, x]) => bodyLooksSecret(x, k));
  return false;
}

/** One server in `.strukt/mcp.json`: what runs or where it connects. Secrets are only named. */
export const ProjectMcpServer = z
  .object({
    /** The name people see (`PostHog`). */
    title: z.string().trim().min(1).max(80).optional(),
    /** Its name in the MCP Registry, when it came from there. */
    registryName: z.string().max(200).optional(),
    command: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[A-Za-z0-9_./@+-]+$/, 'Give a program name or a path without spaces.')
      .optional(),
    args: z.array(z.string().max(2000)).max(64).optional(),
    env: z.record(EnvName, PlainOrSecret).optional(),
    url: z.string().max(2000).optional(),
    /** `http` (Streamable HTTP, the default for a URL) or `sse`. */
    transport: z.enum(['http', 'sse']).optional(),
    headers: z.record(HeaderName, PlainOrSecret).optional(),
    /** `oauth`: each person signs in through the browser; tokens go to their Keychain. */
    auth: z.enum(['oauth', 'none']).optional(),
    /**
     * An API source (ADR 0028): an HTTP API Strukt reads itself, served as its own internal
     * server. Instead of a command or a URL.
     */
    api: ProjectApiSource.optional(),
    /** Only these apps of the repo get it; every project of the repo when left out. */
    projects: z.array(z.string().regex(APP_KEY)).max(64).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    if ([s.command, s.url, s.api].filter(Boolean).length !== 1)
      ctx.addIssue({ code: 'custom', message: 'Give either a command, a URL or an API source.' });
    if (s.api && (s.args?.length || s.env || s.headers || s.transport || s.auth))
      ctx.addIssue({
        code: 'custom',
        message: 'An API source keeps its headers, query and auth inside api.',
      });
    if (s.url && (s.args?.length || s.env))
      ctx.addIssue({ code: 'custom', message: 'A server with a URL takes headers, not args or env.' });
    if (s.command && (s.headers || s.transport || s.auth === 'oauth'))
      ctx.addIssue({ code: 'custom', message: 'A command takes args and env, not headers or a sign-in.' });
    for (const [where, values] of [
      ['env', s.env],
      ['headers', s.headers],
      ['api.headers', s.api?.headers],
      ['api.query', s.api?.query],
    ] as const)
      for (const [name, value] of Object.entries(values ?? {}))
        if (typeof value === 'string' && looksSecret(name, value))
          ctx.addIssue({
            code: 'custom',
            path: [...where.split('.'), name],
            message: `${name} looks like a secret. Name it with { "secret": true } instead; its value stays in the Keychain.`,
          });
    for (const [i, a] of (s.args ?? []).entries())
      if (VALUE_LOOKS_SECRET.some((re) => re.test(a)))
        ctx.addIssue({
          code: 'custom',
          path: ['args', i],
          message: 'An argument looks like a secret. Pass it in env as a named secret instead.',
        });
    if (s.api) {
      try {
        const u = new URL(s.api.url);
        for (const [name, value] of u.searchParams)
          if (looksSecret(name, value))
            ctx.addIssue({
              code: 'custom',
              path: ['api', 'url'],
              message: `The address's ${name} looks like a secret. Put it in query as { "secret": true } instead.`,
            });
        if (u.username || u.password)
          ctx.addIssue({
            code: 'custom',
            path: ['api', 'url'],
            message: 'Take the user name and password out of the address. Use basic auth instead.',
          });
      } catch {
        ctx.addIssue({ code: 'custom', path: ['api', 'url'], message: 'Not a web address.' });
      }
      if (s.api.auth?.type === 'basic' && looksSecret('username', s.api.auth.username))
        ctx.addIssue({
          code: 'custom',
          path: ['api', 'auth', 'username'],
          message: 'The user name looks like a secret. Keep secrets out of the repo.',
        });
      if (bodyLooksSecret(s.api.body))
        ctx.addIssue({
          code: 'custom',
          path: ['api', 'body'],
          message: 'The body looks like it holds a secret. Keep secrets out of the repo.',
        });
    }
  });
export type ProjectMcpServer = z.infer<typeof ProjectMcpServer>;

/** `.strukt/mcp.json`. */
export const ProjectMcpFile = z
  .object({
    version: z.literal(1),
    servers: z.record(
      z.string().regex(MCP_SERVER_KEY, 'Use lowercase letters, numbers and dashes.'),
      ProjectMcpServer,
    ),
  })
  .strict();
export type ProjectMcpFile = z.infer<typeof ProjectMcpFile>;

/**
 * `.strukt/dashboards/<id>.json`: versioned and declarative. D18.5 owns the full spec; here only
 * what every spec has, so the files can be listed, kept and committed.
 */
export const ProjectDashboardFile = z
  .object({
    version: z.literal(1),
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
    title: z.string().trim().min(1).max(120),
  })
  .loose();
export type ProjectDashboardFile = z.infer<typeof ProjectDashboardFile>;

/** The files `.strukt/` may hold outside `local/`. Anything else is not project config. */
export const STRUKT_CONFIG_PATHS: readonly RegExp[] = [
  /^\.gitignore$/,
  /^project\.json$/,
  /^apps\/[a-z0-9][a-z0-9._-]{0,63}\.json$/,
  /^workflows\/[A-Za-z0-9_-]{1,64}\.ya?ml$/,
  /^apps\/[a-z0-9][a-z0-9._-]{0,63}\/workflows\/[A-Za-z0-9_-]{1,64}\.ya?ml$/,
  /^mcp\.json$/,
  /^dashboards\/[a-z0-9][a-z0-9-]{0,63}\.json$/,
  /^rules(\.[A-Za-z0-9_-]+)?\.md$/,
  /^rules\/[A-Za-z0-9_./-]+\.md$/,
  /^icons\/[a-z0-9][a-z0-9._-]{0,63}\.(png|svg|ico|jpg|jpeg|webp)$/,
];

/** Keys that hold runtime data. They never belong in a committed file. */
const RUNTIME_KEYS = new Set([
  'usage',
  'cost',
  'costs',
  'tokens',
  'spend',
  'metrics',
  'calls',
  'approvals',
  'approved',
  'approvedat',
  'cache',
  'cached',
  'lastvalue',
  'lastvalues',
  'results',
  'history',
  'oauth',
  'accesstoken',
  'refreshtoken',
]);

export interface StruktProblem {
  /** Relative to `.strukt/`. */
  path: string;
  reason: string;
}

/** Why a file in `.strukt/` (outside `local/`) is not project config, or null when it is. */
export function struktFileProblem(path: string, text: string): StruktProblem | null {
  if (path.startsWith('local/')) return null;
  if (!STRUKT_CONFIG_PATHS.some((re) => re.test(path)))
    return { path, reason: 'Not project config. Space files go in .strukt/local/.' };
  if (!path.endsWith('.json')) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { path, reason: 'Not valid JSON.' };
  }
  const walk = (v: unknown, at: string): string | null => {
    if (Array.isArray(v)) {
      for (const [i, x] of v.entries()) {
        const hit = walk(x, `${at}[${i}]`);
        if (hit) return hit;
      }
      return null;
    }
    if (!v || typeof v !== 'object') return null;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (RUNTIME_KEYS.has(k.toLowerCase())) return `${at}${at ? '.' : ''}${k}`;
      const hit = walk(x, `${at}${at ? '.' : ''}${k}`);
      if (hit) return hit;
    }
    return null;
  };
  const hit = walk(value, '');
  if (hit) return { path, reason: `${hit} holds runtime data, which stays on this Mac.` };
  if (path === 'mcp.json') {
    const parsed = ProjectMcpFile.safeParse(value);
    if (!parsed.success) return { path, reason: parsed.error.issues[0]?.message ?? 'Not a valid mcp.json.' };
  }
  return null;
}
