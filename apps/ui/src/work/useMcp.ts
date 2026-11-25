import type { BridgeQuery, BridgeWrite } from '@strukt/shared/browser';
import { create } from 'zustand';
import { useWorkspace } from '../data/workspace';
import type { McpServerView, Recommendation, RegistryServer } from './mcpTypes';

const row = (action: string, label: string, tool: string | null, args: Record<string, string> = {}) => ({
  action,
  label,
  tool,
  args,
});

/** What Integrations shows in a plain browser (no engine): the mock's example. */
export const SAMPLE_SERVERS: McpServerView[] = [
  {
    id: 'linear',
    displayName: 'Linear',
    source: 'registry',
    registryName: 'app.linear/linear',
    transport: 'http',
    command: 'https://mcp.linear.app/mcp',
    env: [],
    category: 'tracker',
    enabled: true,
    status: 'connected',
    error: null,
    checkedAt: Date.now(),
    tools: Array.from({ length: 14 }, (_, i) => `linear_tool_${i}`),
    suggestedCategory: 'tracker',
    mapping: {
      rows: [
        row('listAssigned', 'Items assigned to you', 'list_issues', { assignee: 'me' }),
        row('getItem', 'One item with its description', 'get_issue'),
        row('comment', 'Comment on an item', 'save_comment'),
        row('statuses', 'Statuses an item can move to', 'list_issue_statuses'),
        row('setStatus', 'Move an item to a status', 'save_issue'),
      ],
      fit: { found: 5, total: 5, label: '5 of 5 tracker actions', usable: true },
      mappedAt: Date.now(),
    },
    providerId: 'mcp-linear',
    tested: false,
    confirmedAt: Date.now(),
  },
  {
    id: 'betterstack',
    displayName: 'Better Stack',
    source: 'registry',
    registryName: null,
    transport: 'http',
    command: 'https://mcp.betterstack.com',
    env: [{ name: 'Authorization', value: null, secret: true }],
    category: 'observability',
    enabled: true,
    status: 'connected',
    error: null,
    checkedAt: Date.now(),
    tools: Array.from({ length: 22 }, (_, i) => `tool_${i}`),
    suggestedCategory: 'observability',
    mapping: null,
    providerId: null,
    tested: false,
    confirmedAt: Date.now(),
  },
  {
    id: 'analytics',
    displayName: 'Analytics',
    source: 'manual',
    registryName: null,
    transport: 'api',
    command: 'GET https://api.example.com/v1/stats?signature=<secret>',
    env: [
      { name: 'X-Team', value: 'web', secret: false },
      { name: 'Authorization', value: null, secret: true },
      { name: 'X-Workspace-Key', value: null, secret: true },
    ],
    category: 'other',
    enabled: true,
    status: 'connected',
    error: null,
    checkedAt: Date.now(),
    tools: ['fetch'],
    readOnlyTools: 1,
    suggestedCategory: 'other',
    mapping: null,
    providerId: null,
    tested: false,
    confirmedAt: Date.now(),
  },
];

/** A sample third-party server: only its name says which service, so it just names its publisher. */
const sampleOrigin = (publisher: string, gateway = false) => ({
  official: false,
  service: null,
  publisher,
  gateway,
  basis: 'registry' as const,
});

export const SAMPLE_RESULTS: RegistryServer[] = [
  {
    name: 'com.resend/mcp',
    title: 'Resend',
    description: 'Resend’s own MCP server.',
    version: '',
    repository: 'https://github.com/resend/resend-mcp',
    website: 'https://resend.com/docs/mcp-server',
    category: 'email',
    from: 'known',
    origin: { official: true, service: 'Resend', publisher: 'Resend', gateway: false, basis: 'known' },
    installs: [
      {
        id: 'remote-0',
        label: 'Remote, sign in',
        command: 'https://mcp.resend.com/mcp',
        transport: 'http',
        config: { transport: 'http', url: 'https://mcp.resend.com/mcp', oauth: true },
        inputs: [],
      },
    ],
  },
  {
    name: 'com.neon/mcp',
    title: 'Neon',
    description: 'Official Neon MCP server for managing Neon projects and Postgres databases.',
    version: '2.0.0',
    repository: 'https://github.com/neondatabase/mcp-server-neon',
    website: 'https://neon.com/docs/ai/neon-mcp-server',
    category: 'database',
    from: 'registry',
    origin: { official: true, service: 'Neon', publisher: 'Neon', gateway: false, basis: 'known' },
    installs: [
      {
        id: 'remote-0',
        label: 'Remote (HTTP)',
        command: 'https://mcp.neon.tech/mcp',
        transport: 'http',
        config: {
          transport: 'http',
          url: 'https://mcp.neon.tech/mcp',
          headers: { 'x-read-only': 'false' },
          secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
        },
        inputs: [
          {
            name: 'Authorization',
            description: 'Optional Bearer token with a Neon API key.',
            required: false,
            secret: true,
            default: null,
          },
          {
            name: 'x-read-only',
            description: 'Optional header to enable read-only mode for tool filtering.',
            required: false,
            secret: false,
            default: 'false',
          },
        ],
      },
    ],
  },
  {
    name: 'com.mcparmory/resend',
    title: 'resend',
    description: 'Send email through Resend.',
    version: '1.0.2',
    repository: null,
    website: null,
    category: 'email',
    from: 'registry',
    origin: sampleOrigin('MCP Armory', true),
    installs: [
      {
        id: 'pypi',
        label: 'PyPI (uvx)',
        command: 'uvx mcparmory-resend==1.0.2',
        transport: 'stdio',
        config: { transport: 'stdio', command: 'uvx', args: ['mcparmory-resend==1.0.2'] },
        inputs: [],
      },
    ],
  },
  {
    name: 'io.github.example/bitbucket-mcp',
    title: 'bitbucket-mcp',
    description: 'Pull requests, pipelines and comments for Bitbucket Cloud.',
    version: '1.0.0',
    repository: null,
    website: null,
    category: 'code_host',
    origin: sampleOrigin('example on GitHub'),
    installs: [
      {
        id: 'npm',
        label: 'npm (npx)',
        command: 'npx -y bitbucket-mcp',
        transport: 'stdio',
        config: {
          transport: 'stdio',
          command: 'npx',
          args: ['-y', 'bitbucket-mcp'],
          secretEnv: ['BITBUCKET_TOKEN'],
        },
        inputs: [
          {
            name: 'BITBUCKET_TOKEN',
            description: 'An app password',
            required: true,
            secret: true,
            default: null,
          },
        ],
      },
    ],
  },
  {
    name: 'io.github.example/bitbucket-server',
    title: 'bitbucket-server',
    description: 'Bitbucket Data Center: repos, PRs, reviewers.',
    version: '1.0.0',
    repository: null,
    website: null,
    category: 'code_host',
    origin: sampleOrigin('example on GitHub'),
    installs: [
      {
        id: 'pypi',
        label: 'PyPI (uvx)',
        command: 'uvx bitbucket-server-mcp',
        transport: 'stdio',
        config: { transport: 'stdio', command: 'uvx', args: ['bitbucket-server-mcp'] },
        inputs: [],
      },
    ],
  },
];

export const SAMPLE_RECOMMENDATIONS: Recommendation[] = [
  {
    key: 'sample:resend',
    repo: 'harbor',
    service: 'Resend',
    category: 'email',
    search: 'resend',
    title: 'harbor uses Resend',
    detail:
      'Found `resend` in packages/email and `RESEND_API_KEY` in .env.example. Connect the Resend MCP under Email?',
    official: SAMPLE_RESULTS[0]!,
    domain: 'resend.com',
  },
];

/** The MCP tab's suggestions in a plain browser: one per project, one of them dismissed. */
export const SAMPLE_SUGGESTIONS: Recommendation[] = [
  {
    ...SAMPLE_RECOMMENDATIONS[0]!,
    key: 'project:api:resend',
    title: 'api uses Resend',
    project: 'api',
    projectId: 'api',
    from: '.env.example',
    hidden: false,
  },
  {
    key: 'project:web:sentry',
    repo: 'web',
    service: 'Sentry',
    category: 'observability',
    search: 'sentry',
    title: 'web uses Sentry',
    detail: 'Found `@sentry/nextjs` in apps/web and `SENTRY_DSN` in .env.example.',
    official: null,
    domain: 'sentry.io',
    project: 'web',
    projectId: 'web',
    from: 'apps/web',
    hidden: false,
  },
  {
    key: 'project:strukt:stripe',
    repo: 'strukt',
    service: 'Stripe',
    category: 'other',
    search: 'stripe',
    title: 'strukt uses Stripe',
    detail: 'Found `stripe` in packages/billing.',
    official: null,
    domain: 'stripe.com',
    project: 'strukt',
    projectId: 'strukt',
    from: 'packages/billing',
    hidden: true,
  },
];

interface McpState {
  servers: McpServerView[] | null;
  recommendations: Recommendation[];
  /** Every project's recommendations with the dismissed ones marked (the MCP tab). Null while they load. */
  suggestions: Recommendation[] | null;
  results: RegistryServer[] | null;
  query: string;
  searching: boolean;
  error: string | null;
  load(): Promise<void>;
  /** Reads every project's recommendations, the dismissed ones too. */
  loadSuggestions(): Promise<void>;
  /** Not for its project, or back again. Updates the list right away. */
  hideSuggestion(r: Pick<Recommendation, 'key'>, hidden: boolean): Promise<void>;
  search(query: string): Promise<void>;
  /** Reads from the engine; throws with its message. */
  read<T>(path: BridgeQuery, input?: unknown): Promise<T>;
  /** Changes something, then reloads the servers. Throws with the engine's message. */
  act<T = unknown>(path: BridgeWrite, input: unknown): Promise<T>;
}

/**
 * The MCP Registry's servers for a search, official ones first, the way Discover lists them.
 * The sample results outside the app. Throws with the engine's message.
 */
export async function searchRegistry(query: string, limit = 20): Promise<RegistryServer[]> {
  if (!live()) {
    const q = query.trim().toLowerCase();
    return SAMPLE_RESULTS.filter(
      (r) => !q || `${r.name} ${r.title} ${r.description}`.toLowerCase().includes(q),
    ).slice(0, limit);
  }
  const res = await window.strukt!.query<{ servers: RegistryServer[] }>('mcp.search', { query, limit });
  return res.servers;
}

export const live = () =>
  typeof window !== 'undefined' && Boolean(window.strukt) && useWorkspace.getState().source === 'engine';

export const useMcp = create<McpState>()((set, get) => ({
  servers: null,
  recommendations: [],
  suggestions: null,
  results: null,
  query: '',
  searching: false,
  error: null,
  async load() {
    if (!live()) return set({ servers: SAMPLE_SERVERS, recommendations: SAMPLE_RECOMMENDATIONS });
    try {
      const [servers, recommendations] = await Promise.all([
        window.strukt!.query<McpServerView[]>('mcp.list'),
        window.strukt!.query<Recommendation[]>('mcp.recommendations'),
      ]);
      set({ servers, recommendations, error: null });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  async loadSuggestions() {
    if (!live()) return set({ suggestions: get().suggestions ?? SAMPLE_SUGGESTIONS });
    try {
      set({ suggestions: await window.strukt!.query<Recommendation[]>('mcp.suggestions') });
    } catch (e) {
      set({ suggestions: get().suggestions ?? [], error: e instanceof Error ? e.message : String(e) });
    }
  },
  async hideSuggestion({ key }, hidden) {
    const mark = (to: boolean) =>
      set({ suggestions: (get().suggestions ?? []).map((x) => (x.key === key ? { ...x, hidden: to } : x)) });
    mark(hidden);
    if (!live()) return;
    try {
      await window.strukt!.write('mcp.dismiss', { key, dismissed: hidden });
    } catch (e) {
      mark(!hidden);
      throw e;
    }
  },
  async search(query) {
    set({ query, searching: true });
    try {
      const servers = await searchRegistry(query);
      // A newer search may have started meanwhile; keep only the latest.
      if (get().query === query) set({ results: servers, error: null });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (get().query === query) set({ searching: false });
    }
  },
  async read<T>(path: BridgeQuery, input?: unknown) {
    if (!live()) throw new Error('Open the Strukt app to connect MCP servers.');
    return window.strukt!.query<T>(path, input);
  },
  async act<T>(path: BridgeWrite, input: unknown) {
    if (!live()) throw new Error('Open the Strukt app to connect MCP servers.');
    const result = await window.strukt!.write<T>(path, input);
    await get().load();
    return result;
  },
}));

// Servers loaded before the engine connected are the sample ones; load the real ones once it does.
useWorkspace.subscribe((state, previous) => {
  if (state.source === 'engine' && previous.source !== 'engine' && useMcp.getState().servers !== null) {
    void useMcp.getState().load();
  }
});

/**
 * The official server a recommendation points at, ready to run from here: the service's own,
 * from the recommendation or the registry search (ranked official first). Null when none is
 * official: third-party servers are only used when you pick one in Discover (ADR 0040).
 */
export async function findRecommended(
  search: string,
  official?: RegistryServer | null,
): Promise<RegistryServer | null> {
  if (official?.installs[0]) return official;
  const q = search.toLowerCase();
  const found = live()
    ? (
        await window.strukt!.query<{ servers: RegistryServer[] }>('mcp.search', {
          query: search,
          limit: 10,
        })
      ).servers
    : SAMPLE_RESULTS.filter((x) => `${x.name} ${x.description}`.toLowerCase().includes(q));
  return found.find((x) => x.origin?.official && x.installs[0]) ?? null;
}
