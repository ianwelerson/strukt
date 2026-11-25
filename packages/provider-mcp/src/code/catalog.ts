/**
 * Code mode's catalog (ADR 0061): every MCP tool a session reaches, as a typed async function in
 * a namespace per server (`linear.list_issues(input)`). The agent sees only the server and tool
 * names up front; it reads a tool's types when it needs them (`strukt.describe`), so a server
 * with many tools costs little until it is used.
 */
import type { McpTool } from '../connect';

/** One tool as code reaches it. */
export interface CatalogTool {
  /** The server's id in Strukt, as the requirement and the host know it. */
  server: string;
  /** The tool's own name on its server. */
  tool: string;
  /** `<server ident>.<tool ident>`: how code calls it. */
  path: string;
  ident: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  /** The server marks it as only reading. A hint from a server you confirmed, never a rule. */
  readOnly: boolean;
}

export interface CatalogServer {
  id: string;
  /** The namespace code uses. */
  ident: string;
  name: string;
  tools: CatalogTool[];
}

export interface CodeCatalog {
  servers: CatalogServer[];
  byPath: ReadonlyMap<string, CatalogTool>;
}

/** Names code can't use for a namespace: the helper's, and the globals the sandbox keeps. */
const RESERVED = new Set([
  'strukt',
  'console',
  'JSON',
  'Math',
  'Date',
  'Object',
  'Array',
  'Promise',
  'String',
  'Number',
  'Boolean',
  'Error',
  'Map',
  'Set',
  'RegExp',
  'Symbol',
  'undefined',
  'NaN',
  'Infinity',
  'globalThis',
  // Words JavaScript keeps for itself.
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

/** A name as a JavaScript identifier: `list-pull.requests` → `list_pull_requests`. */
export function toIdent(name: string): string {
  let out = name.replace(/[^A-Za-z0-9_$]/g, '_');
  if (!out) out = '_';
  if (/^[0-9]/.test(out)) out = `_${out}`;
  if (RESERVED.has(out)) out = `${out}_`;
  return out;
}

/** The first free name: `name`, then `name_2`, `name_3`… */
function free(name: string, taken: Set<string>): string {
  let out = name;
  for (let i = 2; taken.has(out); i++) out = `${name}_${i}`;
  taken.add(out);
  return out;
}

export interface CatalogInput {
  id: string;
  name: string;
  tools: readonly McpTool[];
}

export function buildCatalog(servers: readonly CatalogInput[]): CodeCatalog {
  const serverNames = new Set<string>();
  const byPath = new Map<string, CatalogTool>();
  const out: CatalogServer[] = servers.map((s) => {
    const ident = free(toIdent(s.id), serverNames);
    const toolNames = new Set<string>();
    const tools = s.tools.map((t): CatalogTool => {
      const toolIdent = free(toIdent(t.name), toolNames);
      const entry: CatalogTool = {
        server: s.id,
        tool: t.name,
        path: `${ident}.${toolIdent}`,
        ident: toolIdent,
        description: (t.description || t.title || '').trim(),
        inputSchema: t.inputSchema ?? {},
        ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
        readOnly: t.annotations?.readOnlyHint === true,
      };
      byPath.set(entry.path, entry);
      return entry;
    });
    return { id: s.id, ident, name: s.name, tools };
  });
  return { servers: out, byPath };
}

/** Deeper than this, a schema's type is `unknown`: enough to call it, small enough to read. */
const MAX_DEPTH = 5;
const SAFE_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** A JSON Schema as a TypeScript type, for the agent to read. Anything unusual is `unknown`. */
export function schemaType(schema: unknown, depth = 0, indent = ''): string {
  if (!schema || typeof schema !== 'object' || depth > MAX_DEPTH) return 'unknown';
  const s = schema as Record<string, unknown>;
  if ('const' in s) return JSON.stringify(s.const) ?? 'unknown';
  if (Array.isArray(s.enum) && s.enum.length)
    return s.enum
      .slice(0, 30)
      .map((v) => JSON.stringify(v) ?? 'unknown')
      .join(' | ');
  const union = (Array.isArray(s.anyOf) ? s.anyOf : Array.isArray(s.oneOf) ? s.oneOf : null) as
    unknown[] | null;
  if (union?.length)
    return [...new Set(union.slice(0, 10).map((u) => schemaType(u, depth + 1, indent)))].join(' | ');
  if (Array.isArray(s.type))
    return [...new Set(s.type.map((t) => schemaType({ ...s, type: t }, depth, indent)))].join(' | ');
  switch (s.type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      const item = schemaType(s.items, depth + 1, indent);
      return /^[\w.]+$/.test(item) ? `${item}[]` : `Array<${item}>`;
    }
    case 'object':
    case undefined: {
      const props = (s.properties ?? null) as Record<string, unknown> | null;
      if (!props || !Object.keys(props).length) {
        if (s.type === undefined) return 'unknown';
        const extra = s.additionalProperties;
        return extra && typeof extra === 'object'
          ? `Record<string, ${schemaType(extra, depth + 1, indent)}>`
          : 'Record<string, unknown>';
      }
      const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
      const inner = `${indent}  `;
      const lines = Object.entries(props).map(([key, value]) => {
        const name = SAFE_KEY.test(key) ? key : JSON.stringify(key);
        const description =
          value &&
          typeof value === 'object' &&
          typeof (value as { description?: unknown }).description === 'string'
            ? `${inner}/** ${oneLine((value as { description: string }).description, 200)} */\n`
            : '';
        return `${description}${inner}${name}${required.has(key) ? '' : '?'}: ${schemaType(value, depth + 1, inner)};`;
      });
      return `{\n${lines.join('\n')}\n${indent}}`;
    }
    default:
      return 'unknown';
  }
}

const oneLine = (text: string, max: number) => {
  const t = text.replace(/\s+/g, ' ').replace(/\*\//g, '*\\/').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** One tool's declaration: what it does, its input and what it gives back. */
export function declaration(tool: CatalogTool): string {
  const input = schemaType(tool.inputSchema);
  const output = tool.outputSchema ? schemaType(tool.outputSchema) : 'unknown';
  const doc = [
    tool.description ? oneLine(tool.description, 600) : '',
    tool.readOnly ? 'Only reads.' : '',
    tool.outputSchema ? '' : 'Gives back its JSON when the answer is JSON, else its text.',
  ]
    .filter(Boolean)
    .join(' ');
  const arg =
    input === 'unknown' || input === 'Record<string, unknown>' ? `input?: ${input}` : `input: ${input}`;
  return `/** ${doc} */\nfunction ${tool.path}(${arg}): Promise<${output}>;`;
}

/**
 * What `strukt.describe(target)` gives: a whole server's declarations, or one tool's. Null when
 * there is no such server or tool.
 */
export function describeTarget(catalog: CodeCatalog, target: string): string | null {
  const name = target.trim();
  const tool = catalog.byPath.get(name);
  if (tool) return declaration(tool);
  const server = catalog.servers.find((s) => s.ident === name || s.id === name);
  if (!server) return null;
  if (!server.tools.length) return `// ${server.name} lists no tools.`;
  return [`// ${server.name}`, ...server.tools.map(declaration)].join('\n\n');
}

export interface SearchHit {
  path: string;
  description: string;
}

/** Tools that fit the words of `query`, best first, by name and description. */
export function searchTools(catalog: CodeCatalog, query: string, limit = 10): SearchHit[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
  if (!words.length) return [];
  const scored: { hit: SearchHit; score: number }[] = [];
  for (const tool of catalog.byPath.values()) {
    const name = `${tool.path} ${tool.tool}`.toLowerCase();
    const text = tool.description.toLowerCase();
    let score = 0;
    for (const w of words) {
      if (name.includes(w)) score += 3;
      if (text.includes(w)) score += 1;
    }
    if (score > 0)
      scored.push({ hit: { path: tool.path, description: oneLine(tool.description, 160) }, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.hit.path.localeCompare(b.hit.path))
    .slice(0, Math.max(1, Math.min(limit, 50)))
    .map((s) => s.hit);
}

/** The few lines the agent sees up front: each server and its tools' names, nothing more. */
export function overview(catalog: CodeCatalog, maxNames = 40): string {
  if (!catalog.servers.length) return 'No MCP servers reach this session.';
  return catalog.servers
    .map((s) => {
      const names = s.tools.map((t) => t.ident);
      const shown = names.slice(0, maxNames).join(', ');
      const more =
        names.length > maxNames ? `, and ${names.length - maxNames} more (strukt.search finds them)` : '';
      return `- ${s.ident} (${s.name}): ${names.length ? `${shown}${more}` : 'no tools listed'}`;
    })
    .join('\n');
}
