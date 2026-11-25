import { StruktError, type McpOrigin } from '@strukt/shared';
import { z } from 'zod';
import { guessCategory, type CategoryId } from './categories';
import { commandLine, ServerConfig, type ServerConfig as Config } from './config';

/** The official MCP Registry. Searched with `GET /servers?search=…&limit=…&cursor=…`. */
export const REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0.1';

const Input = z
  .object({
    name: z.string().optional(),
    value: z.string().optional(),
    valueHint: z.string().optional(),
    default: z.string().optional(),
    description: z.string().optional(),
    isRequired: z.boolean().optional(),
    isSecret: z.boolean().optional(),
    type: z.string().optional(),
  })
  .passthrough();
type Input = z.infer<typeof Input>;

const Package = z
  .object({
    registryType: z.string(),
    identifier: z.string(),
    version: z.string().optional(),
    runtimeHint: z.string().optional(),
    transport: z.object({ type: z.string(), url: z.string().optional() }).passthrough(),
    runtimeArguments: z.array(Input).optional(),
    packageArguments: z.array(Input).optional(),
    environmentVariables: z.array(Input).optional(),
  })
  .passthrough();
type Package = z.infer<typeof Package>;

const Remote = z
  .object({ type: z.string(), url: z.string(), headers: z.array(Input).optional() })
  .passthrough();
type Remote = z.infer<typeof Remote>;

const Server = z
  .object({
    name: z.string(),
    title: z.string().optional(),
    description: z.string().default(''),
    version: z.string().default(''),
    repository: z.object({ url: z.string().optional() }).passthrough().optional(),
    websiteUrl: z.string().optional(),
    packages: z.array(Package).optional(),
    remotes: z.array(Remote).optional(),
  })
  .passthrough();

const Response = z.object({
  servers: z.array(
    z.object({ server: Server, _meta: z.record(z.string(), z.unknown()).optional() }).passthrough(),
  ),
  metadata: z
    .object({ nextCursor: z.string().optional(), count: z.number().optional() })
    .passthrough()
    .optional(),
});

/** A value you fill in before connecting. */
export interface InstallInput {
  name: string;
  description: string;
  required: boolean;
  secret: boolean;
  default: string | null;
}

/** One way to run a registry server, ready to preview. */
export interface InstallOption {
  /** `npm`, `pypi`, `oci`, `remote-0`, … */
  id: string;
  label: string;
  /** The config with plain defaults filled in; secrets named only. */
  config: Config;
  /** The exact command line or URL. */
  command: string;
  transport: Config['transport'];
  /** Variables or headers to fill in: secrets go to the Keychain, the rest into the config. */
  inputs: InstallInput[];
}

export interface RegistryServer {
  name: string;
  title: string;
  description: string;
  version: string;
  repository: string | null;
  website: string | null;
  installs: InstallOption[];
  /** Strukt's guess for the category picker. */
  category: CategoryId;
  /** Its remote addresses and package names, as listed: who publishes it is read from them. */
  remotes: string[];
  packages: string[];
  /** Where Strukt found it: the registry, its list of official servers, or a docs lookup. */
  from: 'registry' | 'known' | 'lookup';
  /** Who publishes it, and whether it is the service's own. Null when nothing says. */
  origin: McpOrigin | null;
}

export interface RegistrySearch {
  servers: RegistryServer[];
  nextCursor: string | null;
}

const inputOf = (i: Input): InstallInput => ({
  name: i.name ?? '',
  description: i.description ?? '',
  required: i.isRequired === true,
  secret: i.isSecret === true,
  default: i.default ?? null,
});

/** Named and positional arguments that have a value; the rest can't be filled for you. */
function argsOf(list: readonly Input[] | undefined): string[] {
  const out: string[] = [];
  for (const a of list ?? []) {
    const value = a.value ?? a.default;
    if (a.type === 'named' && a.name) {
      out.push(a.name);
      if (value !== undefined) out.push(value);
    } else if (value !== undefined) out.push(value);
  }
  return out;
}

const RUNTIMES: Record<
  string,
  { command: string; label: string; spec: (p: Package) => string; pre: string[] }
> = {
  npm: {
    command: 'npx',
    label: 'npm',
    spec: (p) => (p.version ? `${p.identifier}@${p.version}` : p.identifier),
    pre: ['-y'],
  },
  pypi: {
    command: 'uvx',
    label: 'PyPI',
    spec: (p) => (p.version ? `${p.identifier}==${p.version}` : p.identifier),
    pre: [],
  },
  nuget: {
    command: 'dnx',
    label: 'NuGet',
    spec: (p) => (p.version ? `${p.identifier}@${p.version}` : p.identifier),
    pre: ['--yes'],
  },
};

function packageOption(p: Package, n: number): InstallOption | null {
  if (p.transport.type !== 'stdio') return null;
  const envs = p.environmentVariables ?? [];
  const plain = Object.fromEntries(
    envs.filter((e) => e.name && !e.isSecret && e.default !== undefined).map((e) => [e.name!, e.default!]),
  );
  const secretEnv = envs.filter((e) => e.name && e.isSecret).map((e) => e.name!);
  const runtime = argsOf(p.runtimeArguments);
  const pkgArgs = argsOf(p.packageArguments);
  let command: string;
  let args: string[];
  let label: string;
  if (p.registryType === 'oci') {
    command = 'docker';
    label = 'Docker';
    args = [
      'run',
      '-i',
      '--rm',
      ...envs.filter((e) => e.name).flatMap((e) => ['-e', e.name!]),
      ...runtime,
      p.identifier,
      ...pkgArgs,
    ];
  } else {
    const r = RUNTIMES[p.registryType];
    if (!r) return null;
    command = p.runtimeHint && /^[a-z]+$/.test(p.runtimeHint) ? p.runtimeHint : r.command;
    label = `${r.label} (${command})`;
    // A runtime argument that already names the package (`--from pkg==1.0`) runs it.
    const named = runtime.some((a) => a.includes(p.identifier));
    args = [...(command === r.command ? r.pre : []), ...runtime, ...(named ? [] : [r.spec(p)]), ...pkgArgs];
  }
  const parsed = ServerConfig.safeParse({ transport: 'stdio', command, args, env: plain, secretEnv });
  if (!parsed.success) return null;
  return {
    id: n ? `${p.registryType}-${n}` : p.registryType,
    label,
    config: parsed.data,
    command: commandLine(parsed.data),
    transport: 'stdio',
    inputs: envs.filter((e) => e.name).map(inputOf),
  };
}

function remoteOption(r: Remote, n: number): InstallOption | null {
  const transport =
    r.type === 'sse' ? 'sse' : r.type === 'streamable-http' || r.type === 'http' ? 'http' : null;
  if (!transport) return null;
  const headers = r.headers ?? [];
  const parsed = ServerConfig.safeParse({
    transport,
    url: r.url,
    headers: Object.fromEntries(
      headers
        .filter((h) => h.name && !h.isSecret && (h.value ?? h.default))
        .map((h) => [h.name!, (h.value ?? h.default)!]),
    ),
    secretHeaders: headers
      .filter((h) => h.name && h.isSecret)
      .map((h) => ({
        name: h.name!,
        ...(/bearer/i.test(`${h.description ?? ''} ${h.value ?? ''}`) &&
        h.name!.toLowerCase() === 'authorization'
          ? { prefix: 'Bearer ' }
          : {}),
      })),
  });
  if (!parsed.success) return null;
  return {
    id: `remote-${n}`,
    label: transport === 'sse' ? 'Remote (SSE)' : 'Remote (HTTP)',
    config: parsed.data,
    command: commandLine(parsed.data),
    transport,
    inputs: headers.filter((h) => h.name).map(inputOf),
  };
}

/** How each package or remote of a registry entry runs, as configs Strukt can preview. */
export function installOptions(server: z.infer<typeof Server>): InstallOption[] {
  const counts = new Map<string, number>();
  const out: InstallOption[] = [];
  for (const p of server.packages ?? []) {
    const n = counts.get(p.registryType) ?? 0;
    counts.set(p.registryType, n + 1);
    const o = packageOption(p, n);
    if (o) out.push(o);
  }
  (server.remotes ?? []).forEach((r, i) => {
    const o = remoteOption(r, i);
    if (o) out.push(o);
  });
  return out;
}

export const RegistrySearchInput = z
  .object({
    query: z.string().trim().max(100).default(''),
    cursor: z.string().max(400).optional(),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict();

export interface RegistryClientOptions {
  /** Default: the global fetch. Tests pass recorded responses. */
  fetch?: (
    url: string,
    init?: { signal?: AbortSignal },
  ) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  baseUrl?: string;
  timeoutMs?: number;
}

/** Searches the official MCP Registry (latest versions only). */
export function createRegistryClient(options: RegistryClientOptions = {}) {
  const base = (options.baseUrl ?? REGISTRY_URL).replace(/\/$/, '');
  const doFetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  return {
    async search(input: z.input<typeof RegistrySearchInput>): Promise<RegistrySearch> {
      const { query, cursor, limit } = RegistrySearchInput.parse(input);
      const params = new URLSearchParams({ limit: String(limit), version: 'latest' });
      if (query) params.set('search', query);
      if (cursor) params.set('cursor', cursor);
      let res: Awaited<ReturnType<typeof doFetch>>;
      try {
        res = await doFetch(`${base}/servers?${params.toString()}`, {
          signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        });
      } catch (error) {
        throw new StruktError('UNAVAILABLE', 'The MCP Registry can’t be reached. Check your connection.', {
          cause: error,
        });
      }
      if (!res.ok)
        throw new StruktError('UNAVAILABLE', `The MCP Registry answered ${res.status}. Try again later.`);
      const parsed = Response.safeParse(await res.json());
      if (!parsed.success)
        throw new StruktError('UNAVAILABLE', 'The MCP Registry sent something Strukt can’t read.');
      const seen = new Set<string>();
      const servers: RegistryServer[] = [];
      for (const { server } of parsed.data.servers) {
        if (seen.has(server.name)) continue;
        seen.add(server.name);
        servers.push({
          name: server.name,
          title: server.title ?? server.name.split('/').pop() ?? server.name,
          description: server.description,
          version: server.version,
          repository: server.repository?.url ?? null,
          website: server.websiteUrl ?? null,
          installs: installOptions(server),
          category: guessCategory(`${server.name} ${server.title ?? ''} ${server.description}`),
          remotes: (server.remotes ?? []).map((r) => r.url),
          packages: (server.packages ?? []).map((p) => p.identifier),
          from: 'registry',
          origin: null,
        });
      }
      return { servers, nextCursor: parsed.data.metadata?.nextCursor ?? null };
    },
  };
}
export type RegistryClient = ReturnType<typeof createRegistryClient>;
