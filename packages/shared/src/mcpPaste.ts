/**
 * Reads an MCP server config pasted from a service's docs (UF-014): an `mcpServers` JSON block
 * (or one server's object), an add command (`claude mcp add …`, `… mcp add-json …`), a command
 * line with variables in front, or a bare address. Returns what the Add an MCP server form
 * needs, with every value that looks like a key marked secret, so the form moves it into a
 * secret field (Keychain) before anything is saved. Placeholders (`<your-key>`, `${API_KEY}`)
 * come back empty, for you to fill in. Pure and browser-safe.
 */

export interface PastedValue {
  name: string;
  /** The value given, or '' for a placeholder. */
  value: string;
  secret: boolean;
  /** Put before a secret header's value when sent, like `Bearer `. */
  prefix?: string;
}

export interface PastedServer {
  /** Its key in the block, or one made from the package or address. */
  key: string;
  /** A name for people: "Resend". */
  displayName: string;
  transport: 'stdio' | 'http' | 'sse';
  command: string;
  args: string[];
  url: string;
  /** Variables a local server runs with. */
  env: PastedValue[];
  /** Headers sent to a remote server. */
  headers: PastedValue[];
}

export interface PasteResult {
  servers: PastedServer[];
  /** Why nothing could be read, in plain words. */
  problem: string | null;
}

const SECRET_NAME = /key|token|secret|passw|pat$|^pat_|auth|credential|bearer|session|cookie|private/i;
/** Names that look like keys but hold none. */
const PLAIN_NAME = /^(auth_?(url|host|domain|type|mode|method)|.*_(url|host|region|domain|endpoint|id))$/i;

export const isSecretVarName = (name: string): boolean => SECRET_NAME.test(name) && !PLAIN_NAME.test(name);

/** A value the docs left for you to fill: `<your-key>`, `${API_KEY}`, `YOUR_API_KEY`, `re_xxx…`. */
export function isPlaceholder(value: string): boolean {
  const v = value.trim();
  return (
    !v ||
    /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(v) ||
    /^\{\{.*\}\}$/.test(v) ||
    /^<.*>$/.test(v) ||
    /^\[.*\]$/.test(v) ||
    /\byour[_\s-]/i.test(v) ||
    /^(your|my)[A-Z_]/.test(v) ||
    /^[A-Z][A-Z0-9_]*_(KEY|TOKEN|SECRET)$/.test(v) ||
    /x{4,}|\*{4,}|\.{3}|…/i.test(v)
  );
}

const STRIP = /^[\s$>]+/;

/** Splits a command line as a shell would: quotes keep, backslash-newlines join. */
export function shellWords(line: string): string[] {
  const text = line.replace(/\\\r?\n/g, ' ').replace(/\r?\n/g, ' ');
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < text.length) cur += text[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (/\s/.test(c)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else if (c === '\\' && i + 1 < text.length) cur += text[++i];
    else cur += c;
  }
  if (cur || has) out.push(cur);
  return out;
}

const titleOf = (key: string): string =>
  key
    .replace(/^@[^/]+\//, '')
    .replace(/[@=]{1,2}[\w.^~-]*$/, '')
    .replace(/(^|[-_])(mcp|server)(?=$|[-_])/gi, '$1')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ') || key;

const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/^@[^/]+\//, '')
    .replace(/[@=]{1,2}[\w.^~-]*$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'server';

/** "mcp.resend.com" → "resend". */
function serviceOfUrl(url: string): string {
  try {
    const parts = new URL(url).hostname.split('.').filter((p) => !/^(www|mcp|api|app)$/.test(p));
    return parts.length > 1 ? parts[parts.length - 2]! : (parts[0] ?? 'server');
  } catch {
    return 'server';
  }
}

/** The program a command runs, for its name: `npx -y resend-mcp` → `resend-mcp`. */
function packageOf(command: string, args: readonly string[]): string {
  const runners = /^(npx|uvx|bunx|pnpm|dlx|dnx|pipx|docker|deno|node|python3?|uv)$/;
  const base = command.split('/').pop() ?? command;
  if (!runners.test(base)) return base;
  const words = args.filter((a) => !a.startsWith('-') && !/^(run|dlx|exec|x|tool)$/.test(a));
  return words[0]?.split('/').pop() ?? base;
}

function valueOf(name: string, raw: unknown, header: boolean): PastedValue {
  const text = typeof raw === 'string' ? raw : raw === undefined || raw === null ? '' : String(raw);
  const secret = header
    ? isSecretVarName(name) || /^(authorization|x-api-key|api-key)$/i.test(name)
    : isSecretVarName(name);
  if (header && /^authorization$/i.test(name)) {
    const m = /^(Bearer|Token|Basic)\s+(.*)$/i.exec(text.trim());
    if (m) {
      const value = isPlaceholder(m[2]!) ? '' : m[2]!.trim();
      return { name, value, secret: true, prefix: `${m[1]} ` };
    }
  }
  return { name, value: secret && isPlaceholder(text) ? '' : text, secret };
}

function fromObject(key: string | null, o: Record<string, unknown>): PastedServer | null {
  const url = [o.url, o.serverUrl, o.httpUrl, o.uri].find((v): v is string => typeof v === 'string');
  const type = String(o.type ?? o.transport ?? '').toLowerCase();
  if (typeof o.command === 'string' && o.command.trim()) {
    const words = shellWords(o.command);
    const args = Array.isArray(o.args) ? o.args.map(String) : [];
    const command = words[0] ?? '';
    const all = [...words.slice(1), ...args];
    const env = isObj(o.env) ? Object.entries(o.env).map(([n, v]) => valueOf(n, v, false)) : [];
    const k = key ?? slugOf(packageOf(command, all));
    return {
      key: slugOf(k),
      displayName: titleOf(key ?? packageOf(command, all)),
      transport: 'stdio',
      command,
      args: all,
      url: '',
      env,
      headers: [],
    };
  }
  if (url && /^https?:\/\//i.test(url)) {
    const headers = isObj(o.headers) ? Object.entries(o.headers).map(([n, v]) => valueOf(n, v, true)) : [];
    const k = key ?? serviceOfUrl(url);
    return {
      key: slugOf(k),
      displayName: titleOf(k),
      transport: type === 'sse' ? 'sse' : 'http',
      command: '',
      args: [],
      url,
      env: [],
      headers,
    };
  }
  return null;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON as docs print it: trailing commas, comments, or a `"name": {…}` without its braces. */
function looseJson(text: string): unknown {
  const clean = text
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/,(\s*[}\]])/g, '$1')
    .trim();
  for (const candidate of [clean, `{${clean}}`]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next shape.
    }
  }
  return undefined;
}

function fromJson(value: unknown, name: string | null = null): PastedServer[] {
  if (!isObj(value)) return [];
  const block = [value.mcpServers, value.servers, isObj(value.mcp) ? value.mcp.servers : undefined].find(
    isObj,
  );
  if (block) return Object.entries(block).flatMap(([k, v]) => (isObj(v) ? (fromObject(k, v) ?? []) : []));
  const one = fromObject(name, value);
  if (one) return [one];
  // `{ "resend": { … } }`
  return Object.entries(value).flatMap(([k, v]) => (isObj(v) ? (fromObject(k, v) ?? []) : []));
}

/** An add command: `claude mcp add [--transport http] [-e K=V] [-H "Name: v"] name url|-- cmd…`. */
function fromAddCommand(words: string[]): PastedServer[] {
  const at = words.findIndex((w, i) => w === 'mcp' && /^(add|add-json)$/.test(words[i + 1] ?? ''));
  if (at < 0) return [];
  const verb = words[at + 1]!;
  const rest = words.slice(at + 2);
  if (verb === 'add-json') {
    const positional = rest.filter(
      (w, i) => !w.startsWith('-') && !(rest[i - 1] ?? '').match(/^(-s|--scope)$/),
    );
    const [name, json] = positional;
    return json ? fromJson(looseJson(json), name ?? null) : [];
  }
  let transport: string | null = null;
  const env: PastedValue[] = [];
  const headers: PastedValue[] = [];
  const positional: string[] = [];
  let tail: string[] | null = null;
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i]!;
    if (w === '--') {
      tail = rest.slice(i + 1);
      break;
    }
    const [flag, inline] =
      w.startsWith('--') && w.includes('=')
        ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)]
        : [w, null];
    const next = () => inline ?? rest[++i] ?? '';
    if (flag === '--transport' || flag === '-t') transport = next().toLowerCase();
    else if (flag === '--env' || flag === '-e') {
      const kv = next();
      const eq = kv.indexOf('=');
      if (eq > 0) env.push(valueOf(kv.slice(0, eq), kv.slice(eq + 1), false));
    } else if (flag === '--header' || flag === '-H') {
      const hv = next();
      const colon = hv.indexOf(':');
      if (colon > 0) headers.push(valueOf(hv.slice(0, colon).trim(), hv.slice(colon + 1).trim(), true));
    } else if (flag.startsWith('-')) {
      // Another option with a value (--scope user, --client-id …), or a switch.
      if (
        !inline &&
        rest[i + 1] &&
        !rest[i + 1]!.startsWith('-') &&
        /^(--scope|-s|--client-id|--callback-port|--client-secret)$/.test(flag)
      )
        i++;
    } else positional.push(w);
  }
  const name = positional[0] ?? null;
  const target = tail ?? positional.slice(1);
  const first = target[0] ?? '';
  if (/^https?:\/\//i.test(first) || transport === 'http' || transport === 'sse') {
    const url = target.find((t) => /^https?:\/\//i.test(t)) ?? '';
    if (!url) return [];
    const k = name ?? serviceOfUrl(url);
    return [
      {
        key: slugOf(k),
        displayName: titleOf(k),
        transport: transport === 'sse' ? 'sse' : 'http',
        command: '',
        args: [],
        url,
        env: [],
        headers,
      },
    ];
  }
  if (!first) return [];
  const k = name ?? packageOf(first, target.slice(1));
  return [
    {
      key: slugOf(k),
      displayName: titleOf(k),
      transport: 'stdio',
      command: first,
      args: target.slice(1),
      url: '',
      env,
      headers: [],
    },
  ];
}

/** Reads whatever was pasted. Nothing runs and nothing is saved. */
export function parsePastedConfig(text: string): PasteResult {
  const trimmed = text.trim();
  if (!trimmed) return { servers: [], problem: null };
  if (/^[[{"]/.test(trimmed)) {
    const servers = fromJson(looseJson(trimmed));
    return servers.length
      ? { servers, problem: null }
      : { servers: [], problem: 'That JSON has no server Strukt can read. It needs a command or a url.' };
  }
  const line = trimmed.replace(STRIP, '');
  const words = shellWords(line);
  const added = fromAddCommand(words);
  if (added.length) return { servers: added, problem: null };
  if (words.length === 1 && /^https?:\/\//i.test(words[0]!)) {
    const k = serviceOfUrl(words[0]!);
    return {
      servers: [
        {
          key: slugOf(k),
          displayName: titleOf(k),
          transport: 'http',
          command: '',
          args: [],
          url: words[0]!,
          env: [],
          headers: [],
        },
      ],
      problem: null,
    };
  }
  // `RESEND_API_KEY=re_… npx -y resend-mcp`: variables in front, then the command.
  const env: PastedValue[] = [];
  let i = 0;
  for (; i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!); i++) {
    const w = words[i]!;
    env.push(valueOf(w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1), false));
  }
  const command = words[i];
  if (!command || /^https?:/.test(command))
    return {
      servers: [],
      problem: 'Paste a JSON block with mcpServers, an add command, a command line or an address.',
    };
  const args = words.slice(i + 1);
  const k = packageOf(command, args);
  return {
    servers: [
      {
        key: slugOf(k),
        displayName: titleOf(k),
        transport: 'stdio',
        command,
        args,
        url: '',
        env,
        headers: [],
      },
    ],
    problem: null,
  };
}
