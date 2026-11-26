import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { CATEGORY_IDS, guessCategory, type CategoryId } from './categories';
import { isReservedServerId, SERVER_ID, ServerConfig } from './config';
import { isPlainObject } from '@strukt/shared';

/**
 * MCP servers you already set up in other apps on this Mac (D17.1): read from their config
 * files, shown with the exact command or URL, and added only after you pick them. Reading runs
 * nothing. Secret values (keys, tokens) never leave the daemon: the preview names them, and the
 * import reads them again from the file and saves them to the Keychain.
 */

export const IMPORT_SOURCES = ['claude-code', 'claude-desktop', 'vscode'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

export interface ImportSourceFile {
  source: ImportSource;
  /** Shown as the group heading. */
  label: string;
  path: string;
  /** Where the servers are in the file: `mcpServers` or VS Code's `servers`. */
  field: 'mcpServers' | 'servers';
}

export function importSourceFiles(home: string = homedir()): ImportSourceFile[] {
  const support = join(home, 'Library', 'Application Support');
  return [
    { source: 'claude-code', label: 'Claude Code', path: join(home, '.claude.json'), field: 'mcpServers' },
    {
      source: 'claude-desktop',
      label: 'Claude Desktop',
      path: join(support, 'Claude', 'claude_desktop_config.json'),
      field: 'mcpServers',
    },
    { source: 'vscode', label: 'VS Code', path: join(support, 'Code', 'User', 'mcp.json'), field: 'servers' },
  ];
}

export interface FoundServer {
  source: ImportSource;
  sourceLabel: string;
  sourcePath: string;
  /** Its name in the other app. */
  name: string;
  /** The id it gets here. */
  id: string;
  displayName: string;
  /** The exact command or URL, with secret values left out. */
  config: ServerConfig;
  /** Variables or headers whose values are secrets; their values go to the Keychain. */
  secrets: string[];
  /** Values that refer to something only the other app knows (`${input:…}`); set them later. */
  unresolved: string[];
  /** A server with this id is already set up. */
  added: boolean;
  /** A guess at its kind from its name, for the category picker. */
  category: CategoryId;
  /** Why it can't be brought over, when it can't. */
  problem?: string;
}

const SECRET_NAME = /(key|token|secret|password|passwd|pass|auth|credential|cookie|session)/i;
/** Values that look like a key or token even under a harmless name. */
const SECRET_VALUE = /^(sk-|ghp_|gho_|github_pat_|xox[abp]-|lin_api_|AKIA)|^[A-Za-z0-9_\-+/=]{32,}$/;
const UNRESOLVED = /\$\{(input|env|command):[^}]+\}/;

const looksSecret = (name: string, value: string) => SECRET_NAME.test(name) || SECRET_VALUE.test(value);

/** A slug for an id: lowercase letters, numbers and dashes, starting with a letter. */
export function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .replace(/-+$/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  if (!SERVER_ID.test(slug)) return 'server';
  return isReservedServerId(slug) ? `${slug}-server` : slug;
}

const StringMap = z.record(z.string(), z.string());

/** One entry of another app's config, as a server config plus the secret values found. */
export function convertEntry(
  name: string,
  raw: unknown,
): {
  config?: ServerConfig;
  secretValues: Record<string, string>;
  secrets: string[];
  unresolved: string[];
  problem?: string;
} {
  const secretValues: Record<string, string> = {};
  const secrets: string[] = [];
  const unresolved: string[] = [];
  if (!isPlainObject(raw)) return { secretValues, secrets, unresolved, problem: 'Not a server entry.' };
  const type = typeof raw.type === 'string' ? raw.type : undefined;
  const url =
    typeof raw.url === 'string' ? raw.url : typeof raw.serverUrl === 'string' ? raw.serverUrl : undefined;
  if (url || type === 'http' || type === 'sse' || type === 'streamable-http') {
    const headers = StringMap.safeParse(raw.headers ?? {});
    const plain: Record<string, string> = {};
    const secretHeaders: { name: string; prefix?: string }[] = [];
    for (const [h, value] of Object.entries(headers.success ? headers.data : {})) {
      if (UNRESOLVED.test(value)) unresolved.push(h);
      if (/^authorization$/i.test(h) || looksSecret(h, value)) {
        const bearer = /^(Bearer|Token)\s+/i.exec(value);
        secretHeaders.push({ name: h, ...(bearer ? { prefix: bearer[0] } : {}) });
        if (!UNRESOLVED.test(value)) secretValues[h] = bearer ? value.slice(bearer[0].length) : value;
        secrets.push(h);
      } else plain[h] = value;
    }
    const parsed = ServerConfig.safeParse({
      transport: type === 'sse' ? 'sse' : 'http',
      url,
      headers: plain,
      secretHeaders,
    });
    if (!parsed.success)
      return {
        secretValues,
        secrets,
        unresolved,
        problem: parsed.error.issues[0]?.message ?? 'Not a valid address.',
      };
    return { config: parsed.data, secretValues, secrets, unresolved };
  }
  if (typeof raw.command !== 'string')
    return { secretValues, secrets, unresolved, problem: 'It has no command or address.' };
  const env = StringMap.safeParse(raw.env ?? {});
  const plain: Record<string, string> = {};
  const secretEnv: string[] = [];
  for (const [k, value] of Object.entries(env.success ? env.data : {})) {
    if (UNRESOLVED.test(value)) unresolved.push(k);
    if (looksSecret(k, value)) {
      secretEnv.push(k);
      secrets.push(k);
      if (!UNRESOLVED.test(value) && value) secretValues[k] = value;
    } else plain[k] = value;
  }
  const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === 'string') : [];
  if (args.some((a) => UNRESOLVED.test(a))) unresolved.push('arguments');
  const parsed = ServerConfig.safeParse({
    transport: 'stdio',
    command: raw.command,
    args,
    env: plain,
    secretEnv,
  });
  if (!parsed.success)
    return {
      secretValues,
      secrets,
      unresolved,
      problem: `${name}: ${parsed.error.issues[0]?.message ?? 'not a command Strukt can run.'}`,
    };
  return { config: parsed.data, secretValues, secrets, unresolved };
}

const MASK = '••••';
const SECRET_PARAM = /(key|token|secret|password|passwd|pwd|auth|signature|sig)/i;

/** A URL with its password and secret-looking query values hidden. Not a URL: as it was. */
function maskUrl(text: string): string {
  return text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, (found) => {
    let url: URL;
    try {
      url = new URL(found);
    } catch {
      return found;
    }
    if (url.password) url.password = MASK;
    for (const [k] of [...url.searchParams]) if (SECRET_PARAM.test(k)) url.searchParams.set(k, MASK);
    return url.toString();
  });
}

/** One argument with credentials hidden: URLs, `Authorization: Bearer …`, `--api-key=…`. */
function maskArg(arg: string): string {
  return maskUrl(arg)
    .replace(/^((?:authorization|proxy-authorization)\s*:\s*(?:bearer|token|basic)?\s*)\S.*$/i, `$1${MASK}`)
    .replace(/^(--?[\w-]*(?:key|token|secret|password)[\w-]*=).+$/i, `$1${MASK}`);
}

/**
 * The scan as anything but the daemon sees it: credentials written into a command's arguments or a
 * URL are hidden (env and header values never come out at all). Importing reads the files again.
 */
export function maskScan(scan: ScanResult): ScanResult {
  return {
    ...scan,
    servers: scan.servers.map((s) => {
      const c = s.config as { args?: string[]; url?: string } | undefined;
      if (!c) return s;
      let prevSecretFlag = false;
      const args = c.args?.map((a) => {
        // `--token value`, `--header 'X-Api-Key: value'`: the value after a secret flag.
        const out = prevSecretFlag ? MASK : maskArg(a);
        prevSecretFlag = /^--?[\w-]*(key|token|secret|password)[\w-]*$/i.test(a);
        return out;
      });
      const config = { ...c, ...(args ? { args } : {}), ...(c.url ? { url: maskUrl(c.url) } : {}) };
      return { ...s, config } as typeof s;
    }),
  };
}

export interface ScanResult {
  servers: FoundServer[];
  /** Files that exist but couldn't be read. */
  unreadable: string[];
  /** The files looked at, found or not. */
  looked: { source: ImportSource; label: string; path: string; found: boolean }[];
}

/** Reads the other apps' files. Runs nothing; secret values stay in `secretValues` (daemon only). */
export function scanForImport(options: {
  files?: ImportSourceFile[];
  taken: (id: string) => boolean;
}): ScanResult & { secretValues: Map<string, Record<string, string>> } {
  const files = options.files ?? importSourceFiles();
  const servers: FoundServer[] = [];
  const unreadable: string[] = [];
  const looked: ScanResult['looked'] = [];
  const secretValues = new Map<string, Record<string, string>>();
  const used = new Set<string>();
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file.path, 'utf8');
    } catch {
      looked.push({ source: file.source, label: file.label, path: file.path, found: false });
      continue;
    }
    looked.push({ source: file.source, label: file.label, path: file.path, found: true });
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      unreadable.push(file.path);
      continue;
    }
    const entries = isPlainObject(json) && isPlainObject(json[file.field]) ? json[file.field] : {};
    for (const [name, raw] of Object.entries(entries as Record<string, unknown>).slice(0, 100)) {
      const converted = convertEntry(name, raw);
      let id = slugOf(name);
      // The same server in two apps keeps one id; the second shows as already found.
      const key = `${file.source}:${name}`;
      const taken = options.taken(id);
      if (!taken && used.has(id)) id = `${id}-${file.source}`.slice(0, 40);
      used.add(id);
      secretValues.set(key, converted.secretValues);
      servers.push({
        source: file.source,
        sourceLabel: file.label,
        sourcePath: file.path,
        name,
        id,
        displayName: name,
        config:
          converted.config ??
          ({ transport: 'stdio', command: 'none', args: [], env: {}, secretEnv: [] } as ServerConfig),
        secrets: converted.secrets,
        unresolved: converted.unresolved,
        added: taken,
        category: guessCategory(name.replace(/[-_]/g, ' ')),
        ...(converted.problem ? { problem: converted.problem } : {}),
      });
    }
  }
  return { servers, unreadable, looked, secretValues };
}

export const ImportPickInput = z
  .object({
    picks: z
      .array(
        z
          .object({
            source: z.enum(IMPORT_SOURCES),
            name: z.string().min(1).max(200),
            category: z.enum(CATEGORY_IDS).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
    /** You saw each server's exact command or URL in the preview and said yes. */
    confirmed: z.literal(true),
  })
  .strict();
