/** MCP integrations as the engine sends them (the daemon's @strukt/provider-mcp views). */
import type { McpOrigin } from '@strukt/shared/browser';

export type McpCategory =
  | 'tracker'
  | 'code_host'
  | 'agent'
  | 'cms'
  | 'email'
  | 'observability'
  | 'docs'
  | 'design'
  | 'database'
  | 'messaging'
  | 'other';

export const MCP_CATEGORIES: { id: McpCategory; label: string }[] = [
  { id: 'tracker', label: 'Tracker' },
  { id: 'code_host', label: 'Code host' },
  { id: 'agent', label: 'AI agent' },
  { id: 'cms', label: 'CMS' },
  { id: 'email', label: 'Email' },
  { id: 'observability', label: 'Observability' },
  { id: 'docs', label: 'Docs' },
  { id: 'design', label: 'Design' },
  { id: 'database', label: 'Database' },
  { id: 'messaging', label: 'Messaging' },
  { id: 'other', label: 'Other' },
];
export const categoryLabel = (id: string) => MCP_CATEGORIES.find((c) => c.id === id)?.label ?? 'Other';

export type StdioConfig = {
  transport: 'stdio';
  command: string;
  args: string[];
  env?: Record<string, string>;
  secretEnv?: string[];
};
export type RemoteConfig = {
  transport: 'http' | 'sse';
  url: string;
  headers?: Record<string, string>;
  secretHeaders?: { name: string; prefix?: string }[];
  /** Signs in through the browser; the token goes to the Keychain. */
  oauth?: boolean;
};
/** An API source (ADR 0028): an HTTP API Strukt calls itself, served as its own server. */
export type ApiSourceConfig = {
  transport: 'api';
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  auth?:
    | { type: 'none' }
    | { type: 'bearer' }
    | { type: 'header'; name: string }
    | { type: 'basic'; username: string }
    | { type: 'query'; name: string };
  headers?: Record<string, string>;
  secretHeaders?: string[];
  query?: Record<string, string>;
  secretQuery?: string[];
  body?: unknown;
  timeoutMs?: number;
  pagination?:
    | { style: 'none' }
    | { style: 'next-link'; items: string; next?: string }
    | { style: 'cursor'; items: string; cursor: string; param: string }
    | { style: 'page'; items: string; param: string; start?: number };
  maxPages?: number;
  refresh?: string;
};
/** A server Strukt connects to over MCP. API sources have their own config. */
export type ServerConfig = StdioConfig | RemoteConfig;

/** One sample of an API source (`mcp.discover`): where its rows are and what fields they have. */
export interface ApiDiscoveryView {
  id: string;
  displayName: string;
  rowsAt: string | null;
  total: number;
  fields: { path: string; type: string; rows: number; values?: string[] }[];
  rows: Record<string, unknown>[];
  metrics: string[];
  dimensions: string[];
  nothing: string | null;
  more: boolean;
}

export interface McpEnv {
  name: string;
  value: string | null;
  secret: boolean;
}

export interface MappingRow {
  action: string;
  label: string;
  tool: string | null;
  args: Record<string, string>;
}

export interface Fit {
  found: number;
  total: number;
  label: string;
  usable: boolean;
}

export interface McpServerView {
  id: string;
  displayName: string;
  source: 'registry' | 'manual' | 'recommended' | 'repo';
  registryName: string | null;
  transport: 'stdio' | 'http' | 'sse' | 'api';
  command: string;
  env: McpEnv[];
  category: string;
  enabled: boolean;
  status: 'unchecked' | 'connected' | 'failed' | 'needs_auth';
  error: string | null;
  checkedAt: number | null;
  tools: string[];
  suggestedCategory: McpCategory;
  mapping: { rows: MappingRow[]; fit: Fit; mappedAt: number } | null;
  /** A mapping Strukt proposed when it connected, waiting for you. Older engines leave it out. */
  proposal?: { rows: MappingRow[]; fit: Fit } | null;
  /** A tracker with no usable mapping yet: Map it to see its issues in Work. */
  needsMapping?: boolean;
  providerId: string | null;
  tested: false;
  /** Who publishes it (ADR 0040). Older engines leave it out. */
  origin?: McpOrigin | null;
  confirmedAt: number;
  /** D18.2: `project` servers come from a repo's .strukt/mcp.json. Older engines leave them out. */
  scope?: 'app' | 'project';
  projectId?: string | null;
  repoKey?: string | null;
  oauth?: boolean;
  readOnlyTools?: number;
  resources?: number;
}

/** A server as one project sees it (`mcp.forProject`). */
export interface ProjectServerView extends McpServerView {
  from: 'app' | 'project' | 'repo';
  off: boolean;
  repoState: 'ok' | 'changed' | 'removed' | 'unreadable';
}

/** A server the repo's .strukt/mcp.json defines that waits for you on this Mac. */
export interface RepoServerPending {
  key: string;
  dismissKey: string;
  displayName: string;
  reason: 'new' | 'changed';
  preview: Omit<McpPreview, 'taken'>;
  /** Sent back with the confirm: only the entry you saw is confirmed. */
  hash: string;
  secrets: string[];
  oauth: boolean;
}

export interface McpPreview {
  id: string;
  displayName: string;
  transport: 'stdio' | 'http' | 'sse' | 'api';
  command: string;
  env: McpEnv[];
  runs: string;
  warnings: string[];
  taken: boolean;
  /** The project's repo has this name in .strukt/mcp.json already. */
  repoTaken?: boolean;
  /** A name free here and in the repo, for Add under another name. */
  otherId?: string;
}

/** Where the project's env files set the variables a server needs (`mcp.envLookup`). Paths only. */
export interface EnvLookup {
  id: string;
  names: string[];
  projects: {
    projectId: string;
    name: string;
    looked: string[];
    found: { name: string; path: string; empty: boolean }[];
  }[];
}

export interface Mapping {
  category: string;
  actions: Record<string, { tool: string; args: Record<string, string> }>;
}

export interface MappingProposal {
  mapping: Mapping;
  sources: Record<string, 'heuristic' | 'model' | 'known'>;
  fit: Fit;
  modelNote: string | null;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Hints the server gives about the tool. */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

export interface InstallInput {
  name: string;
  description: string;
  required: boolean;
  secret: boolean;
  default: string | null;
}

export interface InstallOption {
  id: string;
  label: string;
  config: ServerConfig;
  command: string;
  transport: 'stdio' | 'http' | 'sse' | 'api';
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
  category: McpCategory;
  /** Its remote addresses and package names, as listed. Older engines leave them out. */
  remotes?: string[];
  packages?: string[];
  /** The registry, Strukt's list of official servers, or a docs lookup. */
  from?: 'registry' | 'known' | 'lookup';
  /** Who publishes it (ADR 0040). Older engines leave it out. */
  origin?: McpOrigin | null;
}

export interface Recommendation {
  key: string;
  repo: string;
  service: string;
  category: McpCategory;
  search: string;
  title: string;
  detail: string;
  /** The service's official server, from Strukt's list or a docs lookup. Null when neither has it. */
  official?: RegistryServer | null;
  /** The service's website, for a docs lookup. */
  domain?: string | null;
  /** A project's recommendation: the project, by name and id. Older engines leave them out. */
  project?: string;
  projectId?: string;
  /** Where the first sign of it was found ("apps/web", ".env.example"). */
  from?: string;
  /** You said it is not for this project (listed only when asked for). */
  hidden?: boolean;
}

/** What a docs lookup found on a service's website (`mcp.lookupOfficial`). */
export interface OfficialLookupResult {
  service: string;
  domain: string;
  server: RegistryServer | null;
  reason: string | null;
  pages: string[];
}

/** The tracker actions in the order the mapping shows them. */
export const ACTION_LABELS: Record<string, string> = {
  listAssigned: 'Items assigned to you',
  getItem: 'One item with its description',
  comment: 'Comment on an item',
  statuses: 'Statuses an item can move to',
  setStatus: 'Move an item to a status',
};

/** One tool as a server's profile reads it (`mcp.profile`). */
export interface ProfileTool {
  name: string;
  label: string;
  description: string;
  /** `read`: marked read-only. `write`: changes things. `lookup`: reads by its name, but unmarked. */
  kind: 'read' | 'write' | 'lookup';
  destructive: boolean;
  required: string[];
}

/** What a server gives you, from its tools and resources as last listed (`mcp.profile`). */
export interface McpProfileView {
  id: string;
  displayName: string;
  title: string | null;
  checkedAt: number | null;
  category: string;
  categoryFrom: 'tools' | 'name';
  description: string | null;
  reads: ProfileTool[];
  writes: ProfileTool[];
  lookups: ProfileTool[];
  operations: { id: string; label: string; tools: string[]; write: boolean }[];
  containers: { label: string; tool: string }[];
  dashboard: { ref: string; label: string; kind: 'tool' | 'resource'; asksFirst: boolean }[];
  resources: { kind: 'resource' | 'template'; uri: string; name: string; dashboard: boolean }[];
  signIn: { kind: 'oauth' | 'header' | 'env' | 'none'; secrets: string[]; scopes: string[] };
  counts: { tools: number; reads: number; writes: number; lookups: number; resources: number };
}
