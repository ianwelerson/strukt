// A project's data connections, read from and written to its `.strukt/mcp.json` (Strukt's own
// file). Three kinds, as in Strukt: an MCP server run as a command, an MCP server at a URL
// (Streamable HTTP or SSE), and an API source (ADR 0028), which Strukt serves as an internal
// server with one `fetch` tool. Connecting is Strukt's code (provider-mcp), unchanged. Secrets are
// only named in the file; their values live in the plugin's encrypted secrets.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProjectMcpFile, type ProjectMcpServer } from '@strukt/shared';
import { configFromRepo, oauthSecret, secretsOf, type ServerConfig } from '@strukt/provider-mcp/config';
import {
  processConnector,
  type McpConnection,
  type McpTarget,
  type McpTool,
} from '@strukt/provider-mcp/connect';
import { apiConnection, type ApiTarget } from '@strukt/provider-mcp/api/connection';
import { KeychainOAuthProvider, signInToServer } from '@strukt/provider-mcp/oauth';
import type { SecretStore } from '@strukt/providers';
import type { ApiDeps } from '@strukt/provider-mcp/api/request';
import type { ConnectionView } from '../protocol';

type Secrets = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
};

const fileOf = (root: string) => join(root, '.strukt', 'mcp.json');
const secretKey = (projectId: string, name: string) => `${projectId}|${name}`;
/** Where the entry you allowed is kept: its hash, per project and server. */
const confirmedKey = (projectId: string, id: string) => secretKey(projectId, `confirmed.${id}`);

/** The same JSON, keys sorted: an entry's identity, whatever order the file wrote it in. */
const stable = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(stable)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.keys(v as Record<string, unknown>)
            .sort()
            .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
        )
      : v;
export const entryHash = (entry: ProjectMcpServer) =>
  createHash('sha256')
    .update(JSON.stringify(stable(entry)))
    .digest('hex');
/** Tests answer API calls without a network, through the same seam Strukt's own tests use. */
const apiDeps = (): ApiDeps => (globalThis as { __struktApiDeps?: ApiDeps }).__struktApiDeps ?? {};

export function createConnections(
  secrets: Secrets,
  log: (m: string) => void,
  /** Opens the sign-in page in the browser. */
  openUrl: (url: string) => Promise<void> = async () => {
    throw new Error('Opening the browser isn’t set up.');
  },
) {
  /** One project's secrets as Strukt's OAuth code reads and writes them (its Keychain names, per project). */
  const storeFor = (projectId: string): SecretStore => ({
    get: async (name) => (await secrets.get(secretKey(projectId, name))) ?? undefined,
    set: (name, value) => secrets.set(secretKey(projectId, name), value),
    delete: (name) => secrets.delete(secretKey(projectId, name)),
  });
  const live = new Map<string, { conn: McpConnection; tools: McpTool[]; at: number }>();
  /** Set when the worker stops: nothing opens after that, so no process outlives it. */
  let closed = false;

  function read(root: string): Record<string, ProjectMcpServer> {
    const file = fileOf(root);
    if (!existsSync(file)) return {};
    const parsed = ProjectMcpFile.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success)
      throw new Error(
        `.strukt/mcp.json isn't valid: ${parsed.error.issues[0]?.message ?? 'unknown problem'}`,
      );
    return parsed.data.servers;
  }

  function write(root: string, servers: Record<string, ProjectMcpServer>) {
    const next = ProjectMcpFile.parse({ version: 1, servers });
    mkdirSync(join(root, '.strukt'), { recursive: true });
    writeFileSync(fileOf(root), `${JSON.stringify(next, null, 2)}\n`);
  }

  const kindOf = (e: ProjectMcpServer): ConnectionView['kind'] =>
    e.api ? 'api' : e.command ? 'command' : 'url';
  const detailOf = (e: ProjectMcpServer) =>
    e.api
      ? `${e.api.method ?? 'GET'} ${e.api.url}`
      : e.command
        ? [e.command, ...(e.args ?? [])].join(' ')
        : (e.url ?? '');

  /** A server at a URL that signs in with OAuth. */
  const isOauth = (c: ServerConfig) => 'oauth' in c && c.oauth === true;
  /** The secrets you type in. An OAuth server's token isn't one: its sign-in keeps it. */
  const typedSecrets = (id: string, config: ServerConfig) =>
    secretsOf(id, config).filter((s) => !(isOauth(config) && s.name === 'Authorization'));
  async function secretState(projectId: string, id: string, config: ServerConfig) {
    const out: { name: string; set: boolean }[] = [];
    for (const s of typedSecrets(id, config))
      out.push({ name: s.name, set: Boolean(await secrets.get(secretKey(projectId, s.secret))) });
    return out;
  }
  const signedIn = async (projectId: string, id: string) =>
    Boolean(await secrets.get(secretKey(projectId, oauthSecret(id))));

  /** The target Strukt's connectors take, with secret values filled in from the plugin's secrets. */
  async function targetOf(
    projectId: string,
    id: string,
    entry: ProjectMcpServer,
  ): Promise<McpTarget | ApiTarget> {
    const config = configFromRepo(entry);
    const values = new Map<string, string>();
    const missing: string[] = [];
    for (const s of typedSecrets(id, config)) {
      const v = await secrets.get(secretKey(projectId, s.secret));
      if (v) values.set(s.name, v);
      else missing.push(s.name);
    }
    if (missing.length)
      throw new Error(
        `Needs ${missing.join(', ')}. Add ${missing.length > 1 ? 'them' : 'it'} in Connections.`,
      );
    if (config.transport === 'api')
      return { transport: 'api', id, name: entry.title ?? id, config, secrets: Object.fromEntries(values) };
    if (config.transport === 'stdio')
      return {
        transport: 'stdio',
        command: config.command,
        args: config.args,
        env: {
          ...config.env,
          ...Object.fromEntries(config.secretEnv.map((n) => [n, values.get(n)!])),
          STRUKT_PROCESS: 'mcp',
        },
      };
    if (isOauth(config)) {
      if (!(await signedIn(projectId, id)))
        throw new Error(`Sign in to ${entry.title ?? id} first, in Connections.`);
      // Strukt's OAuth client: the SDK sends the token and refreshes it, kept per project.
      return {
        transport: config.transport,
        url: config.url,
        headers: {
          ...config.headers,
          ...Object.fromEntries(
            config.secretHeaders
              .filter((h) => h.name !== 'Authorization')
              .map((h) => [h.name, `${h.prefix ?? ''}${values.get(h.name)!}`]),
          ),
        },
        authProvider: new KeychainOAuthProvider({ serverId: id, secrets: storeFor(projectId) }),
      };
    }
    return {
      transport: config.transport,
      url: config.url,
      headers: {
        ...config.headers,
        ...Object.fromEntries(
          config.secretHeaders.map((h) => [h.name, `${h.prefix ?? ''}${values.get(h.name)!}`]),
        ),
      },
    };
  }

  type Live = { conn: McpConnection; tools: McpTool[]; at: number };
  /** One connection per server, shared while it opens, so sources refreshing together don't each start one. */
  const opening = new Map<string, Promise<Live>>();

  /**
   * Whether you allowed this exact entry. The file comes with the repo (a clone, a pull, a
   * branch): a command it names runs on your Mac, and your secrets go to the address it names, so
   * nothing connects until you allowed what it says now (as Strukt asks for repo MCP servers).
   */
  const allowed = async (projectId: string, id: string, entry: ProjectMcpServer) =>
    (await secrets.get(confirmedKey(projectId, id))) === entryHash(entry);
  const allow = (projectId: string, id: string, entry: ProjectMcpServer) =>
    secrets.set(confirmedKey(projectId, id), entryHash(entry));

  async function open(projectId: string, root: string, id: string, key: string): Promise<Live> {
    const entry = read(root)[id];
    if (!entry) throw new Error(`${id} isn't in this project's .strukt/mcp.json.`);
    if (closed) throw new Error('Strukt Dashboards is stopping.');
    if (!(await allowed(projectId, id, entry)))
      throw new Error(
        `${entry.title ?? id} is new or changed in .strukt/mcp.json. Check what it runs in Connections and allow it: ${detailOf(entry)}`,
      );
    const target = await targetOf(projectId, id, entry);
    const conn =
      target.transport === 'api'
        ? apiConnection(target, apiDeps())
        : await processConnector({ cwd: root })(target);
    if (closed) {
      await conn.close().catch(() => undefined);
      throw new Error('Strukt Dashboards is stopping.');
    }
    const made: Live = { conn, tools: [...(await conn.listTools())], at: Date.now() };
    live.set(key, made);
    conn.onListChanged?.(() => {
      void conn
        .listTools()
        .then((t) => (made.tools = [...t]))
        .catch(() => undefined);
    });
    log(`connected ${id} (${made.tools.length} tools)`);
    return made;
  }

  async function connect(projectId: string, root: string, id: string): Promise<Live> {
    const key = `${projectId}|${id}`;
    const have = live.get(key);
    if (have) return have;
    let p = opening.get(key);
    if (!p) {
      p = open(projectId, root, id, key).finally(() => opening.delete(key));
      opening.set(key, p);
    }
    return p;
  }

  async function drop(projectId: string, id: string) {
    const key = `${projectId}|${id}`;
    const have = live.get(key);
    live.delete(key);
    await have?.conn.close().catch(() => undefined);
  }

  return {
    connect,
    drop,
    read,
    /** Consent in the browser, tokens to the plugin's secrets for this project, then a fresh connection. */
    async signIn(projectId: string, root: string, id: string) {
      const entry = read(root)[id];
      if (!entry) throw new Error(`${id} isn't in this project's .strukt/mcp.json.`);
      const config = configFromRepo(entry);
      if (!isOauth(config) || config.transport === 'stdio' || config.transport === 'api')
        throw new Error(`${entry.title ?? id} doesn't sign in with OAuth.`);
      // Signing in from Connections, where its address shows, allows this entry.
      await allow(projectId, id, entry);
      await signInToServer({
        serverId: id,
        name: entry.title ?? id,
        url: config.url,
        secrets: storeFor(projectId),
        openUrl,
      });
      await drop(projectId, id);
      log(`signed in to ${id}`);
    },
    async signOut(projectId: string, id: string) {
      const store = storeFor(projectId);
      await store.delete(oauthSecret(id)).catch(() => undefined);
      await drop(projectId, id);
    },
    async list(projectId: string, root: string): Promise<ConnectionView[]> {
      const servers = read(root);
      const out: ConnectionView[] = [];
      for (const [id, entry] of Object.entries(servers)) {
        const config = configFromRepo(entry);
        const sec = await secretState(projectId, id, config);
        const c = live.get(`${projectId}|${id}`);
        out.push({
          id,
          title: entry.title ?? id,
          kind: kindOf(entry),
          detail: detailOf(entry),
          secrets: sec,
          status: !(await allowed(projectId, id, entry))
            ? 'needs_review'
            : sec.some((s) => !s.set)
              ? 'needs_secrets'
              : isOauth(config) && !(await signedIn(projectId, id))
                ? 'needs_sign_in'
                : c
                  ? 'connected'
                  : 'not_connected',
          tools: c ? c.tools.length : null,
          oauth: entry.auth === 'oauth',
        });
      }
      return out;
    },
    /** Adds or replaces one entry and its secret values; nothing secret goes in the file. */
    async save(
      projectId: string,
      root: string,
      id: string,
      entry: ProjectMcpServer,
      values: Record<string, string>,
      /** You wrote or edited this entry in Connections: it counts as allowed. */
      byYou = true,
    ) {
      const servers = { ...read(root), [id]: entry };
      write(root, servers);
      if (byYou) await allow(projectId, id, entry);
      const config = configFromRepo(entry);
      for (const s of secretsOf(id, config)) {
        const v = values[s.name]?.trim();
        if (v)
          await secrets.set(
            secretKey(projectId, s.secret),
            s.prefix && v.toLowerCase().startsWith(s.prefix.trim().toLowerCase())
              ? v.slice(s.prefix.trim().length).trim()
              : v,
          );
      }
      await drop(projectId, id);
    },
    async remove(projectId: string, root: string, id: string) {
      const servers = read(root);
      const entry = servers[id];
      if (!entry) return;
      delete servers[id];
      write(root, servers);
      for (const s of secretsOf(id, configFromRepo(entry)))
        await secrets.delete(secretKey(projectId, s.secret));
      await drop(projectId, id);
    },
    /**
     * Connects and lists tools: what "Test" shows on a connection. Pressed on one that is new or
     * changed in the file, after its command or address was on screen, it allows that entry.
     */
    async check(projectId: string, root: string, id: string, allowIt = false) {
      const entry = read(root)[id];
      if (allowIt && entry) await allow(projectId, id, entry);
      await drop(projectId, id);
      const c = await connect(projectId, root, id);
      return { tools: c.tools.length, names: c.tools.slice(0, 12).map((t) => t.name) };
    },
    async closeAll() {
      closed = true;
      for (const [k, c] of live) {
        live.delete(k);
        await c.conn.close().catch(() => undefined);
      }
    },
  };
}

export type Connections = ReturnType<typeof createConnections>;
