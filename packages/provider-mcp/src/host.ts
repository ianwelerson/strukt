import {
  and,
  eq,
  integrations,
  mcpDismissed,
  mcpProjectOff,
  mcpServers,
  type Database,
  type Json,
  type McpServerRow,
} from '@strukt/db';
import {
  appKeyOf,
  callSignal,
  contentHash,
  deadline,
  isCallStopped,
  isCallTimeout,
  isInterrupted,
  type Interrupts,
  currentToolPath,
  findCommand,
  isPlainObject,
  needsSecretsText,
  secretsNamedIn,
  noKeyNameIn,
  noKeyText,
  keyNameFor,
  rejectedKeyText,
  serviceOf,
  MCP_SERVER_KEY,
  PROJECT_MCP_FILE,
  type ProjectMcpFile,
  ProjectMcpServer,
  readStruktJson,
  removeStruktFile,
  sortedJson,
  STRUKT_DIR,
  writeStruktJson,
} from '@strukt/shared';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  grantedScopes,
  KeychainOAuthProvider,
  refreshServerTokens,
  signInToServer,
  type PendingSignIn,
} from './oauth';
import {
  categoryFromTools,
  profileInstructions,
  profileOf,
  type McpProfile,
  type ProfileSignIn,
} from './profile';
import { createMcpMessageSource, type McpMessageSource } from './messaging';
import { createMcpCms } from './cms';
import type { McpServerSpec, ProviderRegistry, SecretStore, SmallModelProvider } from '@strukt/providers';
import { CATEGORY_IDS, categoryOf, guessCategory, type CategoryId } from './categories';
import {
  checkMapping,
  fitOf,
  heuristicMapping,
  Mapping,
  proposeMapping,
  type Fit,
  type MappingProposal,
} from './mapping';
import { knownMapping, knownServerFor, withKnownActions } from './known';
import { createMcpTracker, trackerIdFor } from './tracker';
import { evidenceText, repoSignals } from './recommend';
import {
  lookupOfficial,
  LookupInput,
  memoryLookupCache,
  officialServerFor,
  rankResults,
  type LookupCache,
  type LookupFetch,
  type LookupResult,
} from './official';
import { readEnvValue, searchEnv } from './envSearch';
import { authFailureOf, reasonTail, withoutRawBody } from './authFailure';
import type { RegistrySearchInput } from './registry';
import {
  createRegistryClient,
  type RegistryClient,
  type RegistrySearch,
  type RegistryServer,
} from './registry';
import {
  API_TOOL,
  apiAuthText,
  apiSecretSlots,
  mcpPublisherLine,
  mcpServiceOf,
  StruktError,
  type McpServiceMatch,
  type McpOrigin,
  type OfficialLookup,
  serverOriginOf,
} from '@strukt/shared';
import { z } from 'zod';
import { apiRequestLine, type ApiConfig } from './api/config';
import { apiConnection, apiToolOf, createApiLimiter, type ApiTarget } from './api/connection';
import { discoverRows, type ApiDiscovery } from './api/discover';

/**
 * A tool's error that is about its key or sign-in, not the call: "Unauthorized", "Invalid API
 * key", "API key is missing". Words only, never a bare number ("Issue #401 not found" is no
 * sign-in).
 */
export const looksLikeAuthError = (text: string): boolean =>
  /\b(unauthori[sz]ed|unauthenticated|not authenticated|authentication (failed|required|error)|invalid (api[ _-]?)?(key|token|credentials)|(api[ _-]?)?key (is )?(missing|invalid|required|not (set|provided|found|valid))|missing (an? )?(api[ _-]?)?(key|token)|no (api[ _-]?)?key (was )?(provided|set|found)|user or token not found)\b/i.test(
    text.slice(0, 2000),
  );

const isMore = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && (v as { more?: unknown }).more === true;
import type { ApiDeps } from './api/request';
import {
  agentSpec,
  commandLine,
  configFromRepo,
  isReservedServerId,
  oauthAccessSecret,
  oauthSecret,
  repoEntryOf,
  secretsOf,
  secretValueFor,
  defaultPrefixFor,
  ServerConfig,
  ServerId,
  slugFor,
  type ServerConfigInput,
} from './config';
import {
  isMissingCommand,
  McpConnectError,
  processConnector,
  type McpConnection,
  type McpConnector,
  type McpResource,
  type McpTarget,
  type McpTool,
  type McpResourceRead,
  type McpToolResult,
} from './connect';

export const MCP_SOURCE = ['registry', 'manual', 'recommended'] as const;

const DisplayName = z.string().trim().min(1).max(80);

export const PreviewServerInput = z
  .object({
    /** A slug; made from the name when left out. */
    id: ServerId.optional(),
    displayName: DisplayName,
    source: z.enum(MCP_SOURCE).default('manual'),
    /** Its name in the MCP Registry. */
    registryName: z.string().max(200).optional(),
    config: ServerConfig,
    /** The project it would be added to: the preview then says whether the repo has the name. */
    projectId: z.string().min(1).max(64).optional(),
    /** Its repository, as the registry lists it: the publisher line links it. */
    repository: z.string().max(500).optional(),
  })
  .strict();

export const AddServerInput = PreviewServerInput.omit({ repository: true })
  .extend({
    /** Values for the secrets the config names (variables or headers). Saved to the Keychain only. */
    secrets: z.record(z.string().max(64), z.string().min(1).max(4000)).default({}),
    /**
     * You saw the exact command or URL (`mcp.preview`) and said yes. A server never runs, not even
     * to list its tools, before this.
     */
    confirmed: z.literal(true),
    /**
     * Add it to this project: its definition goes to the repo's `.strukt/mcp.json` (secrets only
     * named), for the app (or the whole repo, for a whole-repo project). Every project when left out.
     */
    projectId: z.string().min(1).max(64).optional(),
    /**
     * The repo's `.strukt/mcp.json` has an entry by this name already: replace it with this one
     * (a change you then commit). You saw "Replace the repo's <name>" and said yes.
     */
    replaceRepo: z.boolean().default(false),
  })
  .strict();
export type AddServerInput = z.input<typeof AddServerInput>;

export const ServerIdInput = z.object({ id: ServerId }).strict();
/** A service's website, remote address or package, for its icon before it is connected. */
export const SiteIconInput = z.object({ site: z.string().min(3).max(300) }).strict();
export const UpdateServerInput = z
  .object({
    id: ServerId,
    displayName: DisplayName.optional(),
    /** Its new command or address, variables and headers. Secrets only named. */
    config: ServerConfig,
    /** New values for its secrets (Update key). A secret left out keeps its value. */
    secrets: z.record(z.string().max(64), z.string().min(1).max(4000)).default({}),
    /** You saw the exact command or URL it will run with and said yes. */
    confirmed: z.literal(true),
  })
  .strict();
export const RemoveServerInput = z
  .object({
    id: ServerId,
    /** Also take its entry out of the repo's `.strukt/mcp.json` (a change you then commit). */
    fromRepo: z.boolean().default(false),
  })
  .strict();
const EnvVarName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
export const EnvLookupInput = z
  .object({
    id: ServerId,
    /** Look in this project's repo. The server's own project, or every project, when left out. */
    projectId: z.string().min(1).max(64).optional(),
    /** The variables to look for. The server's secrets and its service's keys when left out. */
    names: z.array(EnvVarName).max(10).optional(),
  })
  .strict();
export const UseEnvSecretInput = z
  .object({
    id: ServerId,
    /** The secret it fills: a variable the server runs with, or a header like Authorization. */
    name: z.string().min(1).max(64),
    /** The variable in the env file. The secret's own name when left out. */
    variable: EnvVarName.optional(),
    projectId: z.string().min(1).max(64),
    /** The env file, relative to the repo, as `mcp.envLookup` found it. */
    path: z.string().min(1).max(500),
    /** You saw "Use <variable> from <path>" and said yes. */
    confirmed: z.literal(true),
  })
  .strict();
export const ProjectServersInput = z.object({ projectId: z.string().min(1).max(64) }).strict();
export const SetForProjectInput = z
  .object({ id: ServerId, projectId: z.string().min(1).max(64), enabled: z.boolean() })
  .strict();
export const ConfirmRepoServerInput = z
  .object({
    projectId: z.string().min(1).max(64),
    /** Its key in the repo's `.strukt/mcp.json`. */
    key: ServerId,
    /**
     * The `hash` of the entry you were shown (`RepoServerPending.hash`). If the file changed
     * since, nothing is confirmed: you see the new entry first (D19.4).
     */
    hash: z.string().regex(/^[0-9a-f]{16,128}$/),
    secrets: z.record(z.string().max(64), z.string().min(1).max(4000)).default({}),
    /** You saw the exact command or URL from the repo's file and said yes. */
    confirmed: z.literal(true),
  })
  .strict();
export const DiscoverInput = z
  .object({
    id: ServerId,
    /** Reach it through this project, as a project dashboard does. */
    projectId: z.string().min(1).max(64).optional(),
  })
  .strict();

export const SetEnabledInput = z.object({ id: ServerId, enabled: z.boolean() }).strict();
export const SetSecretInput = z
  .object({ id: ServerId, name: z.string().min(1).max(64), value: z.string().min(1).max(4000) })
  .strict();
export const FinishSignInInput = z
  .object({
    id: ServerId,
    /** The address the browser ended on after you said yes (`http://127.0.0.1:…/callback?code=…`). */
    url: z.string().min(1).max(4000),
  })
  .strict();
export const AddSecretInput = z
  .object({
    id: ServerId,
    /** A header (`Authorization`) for a server with an address, a variable for one that runs here. */
    name: z.string().min(1).max(64),
    value: z.string().min(1).max(4000),
    /** Put before the value in the header, like `Bearer `. `Bearer ` for Authorization when left out. */
    prefix: z.string().max(20).optional(),
  })
  .strict();

export const ProposeInput = z.object({ id: ServerId, category: z.enum(CATEGORY_IDS) }).strict();
export const ConfirmMappingInput = z
  .object({
    id: ServerId,
    mapping: Mapping,
    /** You looked at the mapping and said yes. */
    confirmed: z.literal(true),
  })
  .strict();
export const SetCategoryInput = z.object({ id: ServerId, category: z.enum(CATEGORY_IDS) }).strict();

export const DismissInput = z
  .object({
    key: z.string().min(1).max(1100),
    /** False shows it again (Undo, Suggest again). Left out, it hides it. */
    dismissed: z.boolean().optional(),
  })
  .strict();
export const ProjectRecommendationsInput = z
  .object({
    projectId: z.string().min(1).max(64),
    /** Also list the ones you dismissed, marked `hidden`, so you can bring them back. */
    includeHidden: z.boolean().optional(),
  })
  .strict();
/** The dismiss key for a server in a repo's `.strukt/mcp.json` you said is not for you. */
export const repoDismissKey = (repoRoot: string, key: string): string => `repo-server:${repoRoot}:${key}`;
/** The dismiss key for a recommendation you said is not for one project. */
export const projectRecommendationKey = (projectId: string, search: string): string =>
  `project:${projectId}:${search}`;

/** A service a repo uses that an MCP server could connect. */
export interface Recommendation {
  key: string;
  repo: string;
  service: string;
  category: CategoryId;
  /** What to search the registry for. */
  search: string;
  /** "harbor uses Resend" */
  title: string;
  /** "Found `resend` in packages/email and `RESEND_API_KEY` in .env.example. Connect …?" */
  detail: string;
  /**
   * The service's official server, from Strukt's checked list or a docs lookup (ADR 0040).
   * Null when neither has it: then you pick one in Discover, or look it up on its website.
   */
  official: RegistryServer | null;
  /** The service's website, for a docs lookup. */
  domain: string | null;
  /** A project's recommendation: the project, by name and id. */
  project?: string;
  projectId?: string;
  /** Where the first sign of it was found ("apps/web", ".env.example"). */
  from?: string;
  /** You said it is not for this project. Listed only when asked for. */
  hidden?: boolean;
}

export type McpStatus = McpServerRow['status'];

/** One row of a mapping as the Integrations screen shows it ("getItem → jira_get_issue"). */
export interface MappingRow {
  action: string;
  label: string;
  tool: string | null;
  args: Record<string, string>;
}

/** What you confirm before a server runs. */
export interface McpPreview {
  id: string;
  displayName: string;
  transport: ServerConfig['transport'];
  /** The exact command line, or the URL. */
  command: string;
  /** Plain variables or headers with their values; secrets by name only. */
  env: { name: string; value: string | null; secret: boolean }[];
  /** Plain words about what running it does. */
  runs: string;
  /** Things to know first: an unknown source, a program downloaded at start. */
  warnings: string[];
  /** A server with this id exists already (adding replaces nothing: pick another name). */
  taken: boolean;
  /**
   * The project's repo has an entry by this name in `.strukt/mcp.json`: add it as `otherId`,
   * or replace the repo's entry (`replaceRepo`, after you confirm).
   */
  repoTaken?: boolean;
  /** A name free on this Mac and in the repo, for "Add under another name". */
  otherId?: string;
  /**
   * Who publishes it, in the words the app's connect dialog uses (`mcpPublisherLine`): "Published
   * by Neon itself.", "Runs through someone on GitHub, not Neon." or "Published by usefulapi.io.",
   * then its repository or a note that it lists none. Null for an API source.
   */
  publisher?: string | null;
}

export interface McpServerView {
  id: string;
  displayName: string;
  source: McpServerRow['source'];
  registryName: string | null;
  transport: ServerConfig['transport'];
  command: string;
  env: McpPreview['env'];
  category: string;
  enabled: boolean;
  status: McpStatus;
  error: string | null;
  checkedAt: number | null;
  /** Tool names, as last listed. */
  tools: string[];
  /** A guess for the category picker, from its name and tools. */
  suggestedCategory: CategoryId;
  /** Your confirmed mapping, row by row, with its fit; null before you confirm one. */
  mapping: { rows: MappingRow[]; fit: Fit; mappedAt: number } | null;
  /**
   * A mapping Strukt proposed when it connected that waits for you: some action had no clear
   * tool. Null when there is none, or once you confirm one.
   */
  proposal: { rows: MappingRow[]; fit: Fit } | null;
  /**
   * Its kind is one Strukt uses (a tracker), but no usable mapping is confirmed yet: Work can't
   * show its items until you map it.
   */
  needsMapping: boolean;
  /** The provider it became (`mcp-jira`), when its mapping makes Strukt use it. */
  providerId: string | null;
  /** MCP servers are Community; only built-in providers with contract tests are Tested. */
  tested: false;
  /** Who publishes it, and whether it is the service's own (ADR 0040). Null when nothing says. */
  origin: McpOrigin | null;
  confirmedAt: number;
  /** `app`: every project gets it. `project`: defined in a repo's `.strukt/mcp.json`. */
  scope: 'app' | 'project';
  /** The project you added or confirmed it from. */
  projectId: string | null;
  /** Its key in the repo's `.strukt/mcp.json`. */
  repoKey: string | null;
  /** Signs in through the browser; `signedIn` once a token is in the Keychain. */
  oauth: boolean;
  /** How many of its tools say they only read (a hint from the server). */
  readOnlyTools: number;
  /** Its resources and templates, as last listed. */
  resources: number;
}

/** A server's profile as the card shows it: what it gives you, from its tools as last listed. */
export interface McpServerProfile extends McpProfile {
  id: string;
  displayName: string;
  /** Its own name for itself, when it gives one. */
  title: string | null;
  /** When its tools were last listed; null before its first check. */
  checkedAt: number | null;
  /**
   * The service Strukt recognizes it as (Jira, GitLab, Notion…), and whether Strukt has tested
   * it. Null for a server Strukt doesn't recognize, and for an API source.
   */
  service: McpServiceMatch | null;
  /** Who publishes it, and whether it is the service's own (ADR 0040). */
  origin: McpOrigin | null;
}

/**
 * Whether agents get a server: it is on, and its last check or call didn't fail or get turned
 * down. A server that needs a sign-in, a key or a fix is left out until it works again.
 */
export const offeredToAgents = (r: Pick<McpServerRow, 'enabled' | 'confirmedAt' | 'status'>): boolean =>
  r.enabled && r.confirmedAt > 0 && r.status !== 'needs_auth' && r.status !== 'failed';

/** An API source as an agent sees it: what it calls, never its key (ADR 0028). */
export interface AgentApiSource {
  id: string;
  /** The name you gave it. */
  name: string;
  method: string;
  /** The request it makes, with secret query values shown as `<secret>`. */
  request: string;
  /** GET: it only reads. Any other method asks you first. */
  readOnly: boolean;
  /** Its tool's description: what it calls and how it signs in, in words. */
  description: string;
}

/** A project as the MCP host needs it: which repo, and which app folder. */
export interface McpProjectRef {
  id: string;
  name: string;
  repoPath: string;
  appPath: string;
}

/** A server as one project sees it (D18.2). */
export interface ProjectServerView extends McpServerView {
  /** `app`: added for every project. `project`: for this project. `repo`: from its whole repo. */
  from: 'app' | 'project' | 'repo';
  /** This project turned it off for itself. */
  off: boolean;
  /**
   * The repo's `mcp.json` changed or dropped its entry since you confirmed it, or can't be read
   * now (`unreadable`): it waits for you, and sessions don't get it.
   */
  repoState: 'ok' | 'changed' | 'removed' | 'unreadable';
}

/** An entry of a repo's `.strukt/mcp.json` that isn't valid, and why. */
export interface RepoMcpProblem {
  key: string;
  reason: string;
}

/** A repo's `.strukt/mcp.json` as Strukt reads it. */
interface RepoMcpRead {
  /** The valid entries. */
  file: ProjectMcpFile;
  problems: RepoMcpProblem[];
  /** The whole file can't be read: none of it is used and Strukt doesn't write over it. */
  error: string | null;
  /** The file as it is, so a write keeps the entries Strukt can't read. */
  raw: Record<string, unknown>;
}

/** A server a repo's `.strukt/mcp.json` defines that you haven't confirmed (or that changed). */
export interface RepoServerPending {
  key: string;
  /** Pass to `mcp.dismiss` for Not for me. */
  dismissKey: string;
  displayName: string;
  /** `new`: never confirmed on this Mac. `changed`: its entry changed since you confirmed it. */
  reason: 'new' | 'changed';
  preview: Omit<McpPreview, 'taken'>;
  /** The entry's hash: confirming passes it back, so only what you saw is confirmed. */
  hash: string;
  /** The secrets it needs, by the name you fill in. */
  secrets: string[];
  oauth: boolean;
}

export interface McpHostDeps {
  /** The projects, for which servers reach which project. */
  projects?: () => McpProjectRef[];
  /** Opens a sign-in page in your browser (the daemon runs `open`). */
  openUrl?: (url: string) => Promise<void>;
  /** Strukt's Client ID Metadata Document URL, for OAuth sign-ins. */
  clientMetadataUrl?: string;
  /** The fetch OAuth discovery and token calls use (tests pass a fake). */
  oauthFetch?: typeof fetch;
  /** Where secrets go (the Keychain). Without it, only servers without secrets can be added. */
  secrets?: SecretStore;
  /** Opens connections. Default: runs the program or calls the URL. */
  connector?: McpConnector;
  /** Close a server's connection after this long without a call. Default 5 minutes. */
  idleMs?: number;
  now?: () => number;
  /** Where mapped servers register as providers (a tracker's items then go to Work). */
  registry?: ProviderRegistry;
  /** The small model that proposes mappings. Without one, the heuristics alone propose. */
  smallModel?: () => SmallModelProvider | undefined;
  /**
   * A server became a provider (its tracker mapping was applied), so Work can fetch its items
   * at once instead of on its next timer.
   */
  onMapped?: (providerId: string) => void;
  /** The MCP Registry. Default: the official one over the network. */
  registryClient?: RegistryClient;
  /** Where docs lookups for official servers are kept. Default: in memory. */
  lookupCache?: LookupCache;
  /** How a docs lookup reads the service's pages. Default: the global fetch. */
  lookupFetch?: LookupFetch;
  /** Other apps' MCP config files to import from. Default: the known ones in your home folder. */
  importFiles?: ImportSourceFile[];
  /** Finds a server's favicon on its website. Without it, servers have no icon of their own. */
  icons?: FaviconResolver;
  /**
   * Whether a program is on this Mac now. Read on every view, so a server whose program was
   * missing never shows that once it is installed. Default: the PATH and the usual folders.
   */
  commandFound?: (command: string) => boolean;
  /** How API sources resolve names and send requests. Default: the system's, through the guard. */
  api?: ApiDeps;
  /** Requests one API source makes per minute at most. Default 30. */
  apiRequestsPerMinute?: number;
  /**
   * Sleep and connection drops: calls in flight stop at once, remote connections are dropped,
   * and a call tries once more when the Mac is back online (F-006).
   */
  interrupts?: Interrupts;
  /** A tool call or resource read waits this long at most, unless its caller says otherwise. */
  callTimeoutMs?: number;
}

/** One server's token refresh waits this long at most. */
export const TOKEN_REFRESH_TIMEOUT_MS = 30_000;

/** A fetch whose every request also stops when `signal` aborts. */
const withSignal =
  (fetchFn: typeof fetch, signal: AbortSignal): typeof fetch =>
  (input, init) =>
    fetchFn(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });

/** A tool call waits this long by default. Dashboards ask for less. */
export const MCP_CALL_TIMEOUT_MS = 60_000;
/** After a sleep or a dropped connection, a call waits this long for the Mac to be back online. */
export const MCP_RETRY_WAIT_MS = 60_000;

/** How one call may be cut short. */
export interface McpHostCallOptions {
  /** Stop waiting after this long (default `callTimeoutMs`). */
  timeoutMs?: number;
  /** Stops the call (Stop in a chat). The chat's own signal is picked up without it. */
  signal?: AbortSignal;
  /** Try once more after a sleep or a dropped connection, once back online (default true). */
  retry?: boolean;
}

import { siteConfig, type FaviconResolver } from './favicon';

/** A server Strukt reaches over HTTP or SSE: the kind that has headers, OAuth and a sign-in. */
const isRemote = (c: ServerConfig): c is Extract<ServerConfig, { transport: 'http' | 'sse' }> =>
  c.transport === 'http' || c.transport === 'sse';
import {
  ImportPickInput,
  maskScan,
  scanForImport,
  type ImportSourceFile,
  type ScanResult,
} from './importScan';

const RUNS: Record<string, string> = {
  npx: 'Downloads the package from npm and runs it on your Mac.',
  uvx: 'Downloads the package from PyPI and runs it on your Mac.',
  docker: 'Pulls the image and runs it in Docker on your Mac.',
  dnx: 'Downloads the package from NuGet and runs it on your Mac.',
};

function previewOf(
  id: string,
  displayName: string,
  source: McpServerRow['source'],
  config: ServerConfig,
): Omit<McpPreview, 'taken'> {
  if (config.transport === 'api') return apiPreviewOf(id, displayName, source, config);
  const env: McpPreview['env'] =
    config.transport === 'stdio'
      ? [
          ...Object.entries(config.env).map(([name, value]) => ({ name, value, secret: false })),
          ...config.secretEnv.map((name) => ({ name, value: null, secret: true })),
        ]
      : [
          ...Object.entries(config.headers).map(([name, value]) => ({ name, value, secret: false })),
          ...config.secretHeaders.map((h) => ({ name: h.name, value: null, secret: true })),
        ];
  const program = config.transport === 'stdio' ? (config.command.split('/').pop() ?? config.command) : '';
  const runs =
    config.transport === 'stdio'
      ? (RUNS[program] ?? `Runs ${config.command} on your Mac.`)
      : `Connects to ${new URL(config.url).host} over ${config.transport === 'sse' ? 'SSE' : 'HTTP'}.`;
  const warnings: string[] = [];
  if (source === 'manual') warnings.push('You typed this in, so Strukt can’t tell where it comes from.');
  if (source === 'repo')
    warnings.push(
      "From the repo's .strukt/mcp.json: whoever can commit to the repo wrote it. Check it first.",
    );
  // A registry server's publisher is said where you connect it, with its repository (ADR 0040).
  if (config.transport === 'stdio')
    warnings.push('It runs with your user’s access to files and the network, outside the agent sandbox.');
  return { id, displayName, transport: config.transport, command: commandLine(config), env, runs, warnings };
}

/** What you confirm before an API source is called: the request, its plain values and its secrets. */
function apiPreviewOf(
  id: string,
  displayName: string,
  source: McpServerRow['source'],
  config: ApiConfig,
): Omit<McpPreview, 'taken'> {
  const slots = apiSecretSlots(config);
  const env: McpPreview['env'] = [
    ...Object.entries(config.headers).map(([name, value]) => ({ name, value, secret: false })),
    ...Object.entries(config.query).map(([name, value]) => ({ name, value, secret: false })),
    ...(config.auth.type === 'basic'
      ? [{ name: 'username', value: config.auth.username, secret: false }]
      : []),
    ...slots.map((s) => ({ name: s.name, value: null, secret: true })),
  ];
  const url = new URL(config.url);
  const warnings: string[] = [];
  if (source === 'repo')
    warnings.push(
      "From the repo's .strukt/mcp.json: whoever can commit to the repo wrote it. Check it first.",
    );
  if (config.method !== 'GET')
    warnings.push(
      `${config.method} can change things on ${url.host}. Dashboards call it only after you allow the exact call.`,
    );
  if (url.protocol === 'http:')
    warnings.push(
      'It uses http, so the request and its key travel unencrypted. Use https if the API has it.',
    );
  return {
    id,
    displayName,
    transport: 'api',
    command: commandLine(config),
    env,
    runs: `Calls ${url.host} from Strukt with ${apiAuthText(config.auth).toLowerCase()}. Only public addresses, at most ${config.timeoutMs / 1000} s a call.`,
    warnings,
  };
}

/**
 * MCP servers you added: their config, secrets (Keychain), status and tools, and what agent
 * sessions get. Nothing runs a server before you confirmed its exact command or URL.
 */
export function createMcpHost(database: Database, deps: McpHostDeps = {}) {
  const { db } = database;
  const now = deps.now ?? Date.now;
  const connector = deps.connector ?? processConnector();
  const commandFound = deps.commandFound ?? ((c: string) => findCommand(c, currentToolPath()) !== null);
  const idleMs = deps.idleMs ?? 5 * 60_000;
  const live = new Map<string, { connection: Promise<McpConnection>; timer?: NodeJS.Timeout }>();
  /** One cap per API source while the host runs, across its connections (ADR 0028). */
  const apiLimiter = createApiLimiter(deps.apiRequestsPerMinute, now);
  /** Sign-ins waiting for the browser, by server: their consent page and a way to finish by hand. */
  const signingIn = new Map<string, PendingSignIn>();
  /** What docs lookups found, per service (ADR 0040). */
  const lookups = deps.lookupCache ?? memoryLookupCache();
  const foundLookups = (): OfficialLookup[] =>
    lookups
      .all()
      .map((l) => l.found)
      .filter((f): f is OfficialLookup => Boolean(f));
  const callTimeoutMs = deps.callTimeoutMs ?? MCP_CALL_TIMEOUT_MS;

  const row = (id: string): McpServerRow | undefined =>
    db.select().from(mcpServers).where(eq(mcpServers.id, id)).get();
  const must = (id: string): McpServerRow => {
    const r = row(id);
    if (!r) throw new StruktError('NOT_FOUND', `There is no MCP server called ${id}.`);
    return r;
  };
  const configOf = (r: McpServerRow): ServerConfig => ServerConfig.parse(r.config);
  const toolsOf = (r: McpServerRow): McpTool[] => (r.tools ?? []) as unknown as McpTool[];
  const resourcesOf = (r: McpServerRow): McpResource[] => (r.resources ?? []) as unknown as McpResource[];

  /**
   * A server whose program was missing at its last check but is on this Mac now: it isn't
   * "not installed" any more, only not checked since. Never a stale "not installed".
   */
  function installedSince(r: McpServerRow, config: ServerConfig): string | null {
    if (r.status !== 'failed' || config.transport !== 'stdio' || !isMissingCommand(r.error)) return null;
    if (!commandFound(config.command)) return null;
    const program = config.command.split('/').pop() ?? config.command;
    return `${program} is on this Mac now. Check the server again to start it.`;
  }

  /** Who publishes a connected server, with what docs lookups found. */
  function originOfRow(r: McpServerRow, command: string, category?: string | null): McpOrigin | null {
    const hints = {
      displayName: r.displayName,
      id: r.id,
      registryName: r.registryName,
      transport: r.transport,
      command,
    };
    const service = mcpServiceOf({
      names: [r.displayName, r.id, r.registryName, command],
      category: category ?? r.category,
    });
    return serverOriginOf(hints, service?.name ?? null, foundLookups());
  }

  function view(r: McpServerRow): McpServerView {
    const config = configOf(r);
    const p = previewOf(r.id, r.displayName, r.source, config);
    const since = installedSince(r, config);
    return {
      id: r.id,
      displayName: r.displayName,
      source: r.source,
      registryName: r.registryName,
      transport: r.transport,
      command: p.command,
      env: p.env,
      category: r.category,
      enabled: r.enabled,
      status: since ? 'unchecked' : r.status,
      error: since ?? r.error,
      checkedAt: r.checkedAt,
      tools: toolsOf(r).map((t) => t.name),
      suggestedCategory: guessCategory(
        `${r.displayName} ${r.registryName ?? ''} ${toolsOf(r)
          .map((t) => t.name)
          .join(' ')}`,
      ),
      mapping: mappingView(r),
      proposal: proposalView(r),
      needsMapping: needsMapping(r),
      providerId: usedAsProvider(r) ? trackerIdFor(r.id) : null,
      tested: false,
      origin: originOfRow(r, p.command),
      confirmedAt: r.confirmedAt,
      scope: r.scope,
      projectId: r.projectId,
      repoKey: r.repoKey,
      oauth: isRemote(config) && config.oauth,
      readOnlyTools: toolsOf(r).filter((t) => t.annotations?.readOnlyHint === true).length,
      resources: (r.resources ?? []).length,
    };
  }

  const mappingOf = (r: McpServerRow): Mapping | null => {
    if (!r.mapping) return null;
    const parsed = Mapping.safeParse(r.mapping);
    return parsed.success ? parsed.data : null;
  };

  const rowsOf = (m: Mapping): MappingRow[] =>
    categoryOf(m.category).actions.map((a) => ({
      action: a.id,
      label: a.label,
      tool: m.actions[a.id]?.tool ?? null,
      args: m.actions[a.id]?.args ?? {},
    }));

  function mappingView(r: McpServerRow): McpServerView['mapping'] {
    const m = mappingOf(r);
    if (!m || !r.mappedAt) return null;
    return { rows: rowsOf(m), fit: fitOf(m), mappedAt: r.mappedAt };
  }

  /** A mapping saved without `mappedAt` is one Strukt proposed and you haven't confirmed. */
  function proposalView(r: McpServerRow): McpServerView['proposal'] {
    const m = mappingOf(r);
    if (!m || r.mappedAt) return null;
    return { rows: rowsOf(m), fit: fitOf(m) };
  }

  /** A confirmed mapping whose required actions are there: Strukt uses it like a built-in. */
  function usedAsProvider(r: McpServerRow): boolean {
    const m = mappingOf(r);
    return Boolean(
      r.enabled &&
      r.mappedAt &&
      m &&
      (m.category === 'tracker' || m.category === 'cms' || m.category === 'messaging') &&
      fitOf(m).usable,
    );
  }

  /** A tracker that Work can't use yet: no confirmed mapping with the actions it needs. */
  function needsMapping(r: McpServerRow): boolean {
    return r.enabled && r.category === 'tracker' && !usedAsProvider(r);
  }

  /** Every action of the kind found: a mapping Strukt can apply without asking. */
  const complete = (m: Mapping | null, tools: readonly McpTool[]): boolean => {
    if (!m) return false;
    const fit = fitOf(m);
    return fit.usable && fit.found === fit.total && !checkMapping(m, tools).length;
  };
  const better = (a: Mapping | null, b: Mapping | null): Mapping | null =>
    !a ? b : !b ? a : fitOf(b).found > fitOf(a).found ? b : a;

  /** Saves a mapping as confirmed: a usable tracker one makes the server a provider at once. */
  function saveMapping(id: string, mapping: Mapping, auto: boolean): void {
    db.update(mcpServers)
      .set({
        category: mapping.category,
        mapping: mapping as unknown as Record<string, Json>,
        mappedAt: now(),
        updatedAt: now(),
      })
      .where(eq(mcpServers.id, id))
      .run();
    database.events.append({
      type: 'mcp.mapped',
      subjectType: 'mcp_server',
      subjectId: id,
      data: { category: mapping.category, fit: fitOf(mapping).label, auto },
    });
    syncProviders();
    if (mapping.category === 'tracker' && usedAsProvider(must(id))) deps.onMapped?.(trackerIdFor(id));
  }

  /**
   * Maps a tracker server as part of connecting it: the known mapping for a hosted server
   * Strukt knows (checked against the tools it lists), else one from its tool names, and with
   * `model` the small model's help. Every action found: applied at once. Something unclear:
   * kept as a proposal for you to confirm on its card.
   */
  async function autoMap(
    id: string,
    options: { model?: boolean } = {},
  ): Promise<'mapped' | 'proposed' | 'skipped'> {
    const r = row(id);
    if (!r || !r.enabled || usedAsProvider(r)) return 'skipped';
    const config = configOf(r);
    const url = config.transport === 'stdio' ? null : config.url;
    const known = knownServerFor(url);
    const tools = toolsOf(r);
    // Not given a kind yet: a server Strukt knows by its address, else what its tools clearly
    // are (a Jira server you added by hand still brings its tickets to Work).
    const category =
      r.category !== 'other'
        ? r.category
        : (known?.category ?? categoryFromTools(tools, resourcesOf(r)) ?? r.category);
    // Only trackers: their items go to Work. Other kinds wait for you to map them.
    if (category !== 'tracker') return 'skipped';
    if (!tools.length) return 'skipped';
    let mapping = knownMapping(url, tools, category);
    if (!complete(mapping, tools)) {
      const guessed = heuristicMapping(category, tools);
      mapping = complete(guessed, tools) ? guessed : better(mapping, guessed);
    }
    const small = options.model ? deps.smallModel?.() : undefined;
    if (!complete(mapping, tools) && small) {
      const proposed = (await proposeMapping(category, tools, small)).mapping;
      mapping = complete(proposed, tools) ? proposed : better(mapping, proposed);
    }
    if (complete(mapping, tools)) {
      saveMapping(id, mapping!, true);
      return 'mapped';
    }
    // Something is unclear: you confirm it on the card. Its tools still reach agents.
    const proposal: Mapping = mapping ?? { category, actions: {} };
    db.update(mcpServers)
      .set({
        category,
        mapping: proposal as unknown as Record<string, Json>,
        mappedAt: null,
        updatedAt: now(),
      })
      .where(eq(mcpServers.id, id))
      .run();
    return 'proposed';
  }

  /**
   * Registers each usable tracker mapping as a tracker provider and records it as connected,
   * so Work syncs its items next to the built-in trackers'. Others are taken out again.
   */
  const urlOf = (r: McpServerRow): string | null => {
    const config = configOf(r);
    return config.transport === 'stdio' ? null : config.url;
  };

  /** Messaging servers mapped for the people inbox (D36.18), by server id. */
  const messaging = new Map<string, McpMessageSource>();

  function syncProviders(): void {
    messaging.clear();
    for (const r of db.select().from(mcpServers).all()) {
      const m = mappingOf(r);
      if (m?.category === 'messaging' && usedAsProvider(r))
        messaging.set(
          r.id,
          createMcpMessageSource({
            id: `mcp-${r.id}`,
            displayName: r.displayName,
            mapping: m,
            call: (tool, args) => host.call(r.id, tool, args),
          }),
        );
    }
    const registry = deps.registry;
    if (!registry) return;
    for (const r of db.select().from(mcpServers).all()) {
      const id = trackerIdFor(r.id);
      registry.unregister('tracker', id);
      registry.unregister('cms', id);
      const m = mappingOf(r);
      if (m?.category === 'messaging') continue;
      if (!m || !usedAsProvider(r)) {
        db.update(integrations)
          .set({ status: 'disabled', updatedAt: now() })
          .where(eq(integrations.id, id))
          .run();
        continue;
      }
      if (m.category === 'cms') {
        // A CMS provider: staging, preview tokens and the publish to-do (D14.6).
        registry.register(
          {
            kind: 'cms',
            id,
            displayName: r.displayName,
            description: `MCP server, ${categoryOf(m.category).label}`,
            auth: 'none',
            tested: false,
          },
          createMcpCms({
            id,
            displayName: r.displayName,
            mapping: m,
            call: (tool, args) => host.call(r.id, tool, args),
          }),
        );
        continue;
      }
      registry.register(
        {
          kind: 'tracker',
          id,
          displayName: r.displayName,
          description: `MCP server, ${categoryOf(m.category).label}`,
          auth: 'none',
          tested: false,
        },
        createMcpTracker({
          id,
          displayName: r.displayName,
          // A server Strukt knows gets the actions added since you mapped it (its comments).
          mapping: withKnownActions(m, urlOf(r), toolsOf(r)),
          call: (tool, args) => host.call(r.id, tool, args),
        }),
      );
      const config = { account: r.displayName, method: 'mcp' };
      db.insert(integrations)
        .values({
          id,
          providerId: id,
          kind: 'tracker',
          category: 'tracker',
          name: r.displayName,
          config,
          status: 'connected',
        })
        .onConflictDoUpdate({
          target: integrations.id,
          set: { config, status: 'connected', updatedAt: now() },
        })
        .run();
    }
    // Servers removed since: their providers go too.
    for (const m of registry.list('cms'))
      if (m.id.startsWith('mcp-') && !row(m.id.slice(4))) registry.unregister('cms', m.id);
    for (const m of registry.list('tracker'))
      if (m.id.startsWith('mcp-') && !row(m.id.slice(4))) {
        registry.unregister('tracker', m.id);
        db.update(integrations)
          .set({ status: 'disabled', updatedAt: now() })
          .where(eq(integrations.id, m.id))
          .run();
      }
  }

  /** A free server id: not on this Mac, and not in `alsoTaken` (a repo's entries) when given. */
  function freeId(wanted: string, alsoTaken: ReadonlySet<string> = new Set()): string {
    const base = isReservedServerId(wanted) ? `${wanted}-server` : wanted;
    const free = (id: string) => !row(id) && !alsoTaken.has(id);
    if (free(base)) return base;
    for (let i = 2; i < 100; i++) if (free(`${base}-${i}`)) return `${base}-${i}`;
    throw new StruktError('CONFLICT', 'Too many servers with this name. Give it another.');
  }

  /** Fills in the server's secrets for a connection. Never stored or logged. */
  async function targetOf(r: McpServerRow): Promise<McpTarget | ApiTarget> {
    const config = configOf(r);
    const values = new Map<string, string>();
    const missing: string[] = [];
    for (const s of secretsOf(r.id, config)) {
      const v = await deps.secrets?.get(s.secret);
      if (v) values.set(s.name, v);
      else missing.push(s.name);
    }
    // Every missing secret at once, by name, so the fix asks for exactly those.
    if (missing.length) throw new McpConnectError(needsSecretsText(r.displayName, missing), 'needs_auth');
    if (config.transport === 'api')
      return {
        transport: 'api',
        id: r.id,
        name: r.displayName,
        config,
        secrets: Object.fromEntries(values),
      };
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
    return {
      transport: config.transport,
      url: config.url,
      headers: {
        ...config.headers,
        ...Object.fromEntries(
          config.secretHeaders.map((h) => [h.name, `${h.prefix ?? ''}${values.get(h.name)!}`]),
        ),
      },
      // OAuth: the SDK reads the tokens from the Keychain and refreshes them; no sign-in here.
      ...(config.oauth && deps.secrets
        ? {
            authProvider: new KeychainOAuthProvider({
              serverId: r.id,
              secrets: deps.secrets,
              ...(deps.clientMetadataUrl ? { clientMetadataUrl: deps.clientMetadataUrl } : {}),
            }),
          }
        : {}),
    };
  }

  function setStatus(id: string, status: McpStatus, error: string | null, extra: Partial<McpServerRow> = {}) {
    db.update(mcpServers)
      .set({ status, error, checkedAt: now(), updatedAt: now(), ...extra })
      .where(eq(mcpServers.id, id))
      .run();
  }

  async function drop(id: string) {
    const entry = live.get(id);
    if (!entry) return;
    live.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    await entry.connection.then((c) => c.close()).catch(() => {});
  }

  const mustBeOn = (id: string) => {
    const r = must(id);
    if (!r.enabled) throw new StruktError('CONFLICT', `${r.displayName} is turned off.`);
  };

  /** A connection kept open between calls, closed after a while without one. */
  function connection(id: string): Promise<McpConnection> {
    const r = must(id);
    if (!r.enabled) throw new StruktError('CONFLICT', `${r.displayName} is turned off.`);
    let entry = live.get(id);
    if (!entry) {
      const connection = targetOf(r).then((t) =>
        t.transport === 'api' ? apiConnection(t, { ...deps.api, limiter: apiLimiter }) : connector(t),
      );
      // Its tools changed (list changed): list them again, so cards, dashboards and the next
      // session get the server's list as it is now.
      void connection.then((c) => c.onListChanged?.(() => void relist(id, connection))).catch(() => {});
      entry = { connection };
      live.set(id, entry);
      connection.catch(() => {
        if (live.get(id)?.connection === connection) live.delete(id);
      });
    }
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void drop(id), idleMs);
    entry.timer.unref?.();
    return entry.connection;
  }

  /** Lists a connected server's tools and resources again, after it said they changed. */
  async function relist(id: string, connection: Promise<McpConnection>): Promise<void> {
    if (live.get(id)?.connection !== connection) return;
    try {
      const conn = await connection;
      const tools = await conn.listTools();
      const resources = await conn.listResources().catch(() => []);
      if (!row(id)) return;
      db.update(mcpServers)
        .set({
          tools: [...tools] as unknown as Json[],
          resources: resources as unknown as Json[],
          updatedAt: now(),
        })
        .where(eq(mcpServers.id, id))
        .run();
      database.events.append({
        type: 'mcp.tools_changed',
        subjectType: 'mcp_server',
        subjectId: id,
        data: { tools: tools.length, resources: resources.length },
      });
    } catch {
      // Listed again at its next check.
    }
  }

  /**
   * A sign-in or key the server turned down, in words that say which and what to do (UF-009,
   * UF-011): a key it rejected (Update key), no key at all (No key set), or a sign-in.
   */
  function authText(r: McpServerRow, why: string | null, hint = ''): string {
    const config = configOf(r);
    const name = r.displayName;
    const tail = why ? `: ${why}` : '';
    if (isRemote(config) && config.oauth && !config.secretHeaders.length)
      return `${name} rejected the sign-in${tail}. Sign in again, or add an API token as a secret header.`;
    if (secretsOf(r.id, config).length) return rejectedKeyText(name, why);
    // A remote server with no token to send asks for a browser sign-in: nothing was turned down.
    if (isRemote(config))
      return why
        ? `${name} rejected the sign-in${tail}. Sign in from its card, or add an API token as a secret header.`
        : `${name} needs you to sign in. Sign in from its card.`;
    return noKeyText(name, why, keyNameGuess(r, hint));
  }

  const keyNameGuess = (r: McpServerRow, hint: string): string => keyNameFor(r.displayName, hint);

  /**
   * Runs one request with its timeout and every signal that may stop it: the caller's, the
   * chat turn's it is part of, and the next sleep or dropped connection. A sleep or a drop tries
   * once more after the Mac is back online. A timeout, a stop or an interruption is the call's,
   * not the server's: the server's state stays as it was. Anything else marks it (see `fail`).
   */
  async function bounded<T>(
    id: string,
    options: McpHostCallOptions,
    run: (signal: AbortSignal, timeoutMs: number) => Promise<T>,
  ): Promise<T> {
    const timeoutMs = options.timeoutMs ?? callTimeoutMs;
    const name = () => row(id)?.displayName ?? id;
    const once = () =>
      deadline((signal) => run(signal, timeoutMs), {
        timeoutMs,
        signals: [options.signal, callSignal(), deps.interrupts?.signal()],
        timeoutMessage: `${name()} didn't answer in ${Math.round(timeoutMs / 1000)} s.`,
      });
    const own = (error: unknown) => isCallTimeout(error) || isCallStopped(error) || isInterrupted(error);
    try {
      return await once();
    } catch (error) {
      if (isInterrupted(error) && options.retry !== false && deps.interrupts) {
        const back = await deps.interrupts.whenBack(MCP_RETRY_WAIT_MS, options.signal ?? callSignal());
        if (!back) throw error;
        try {
          return await once();
        } catch (again) {
          if (own(again)) throw again;
          return fail(id, again);
        }
      }
      if (own(error)) throw error;
      return fail(id, error);
    }
  }

  // A sleep or a dropped connection leaves remote connections dead: the next call opens anew.
  deps.interrupts?.onInterrupt(() => {
    for (const id of [...live.keys()]) {
      const r = row(id);
      if (r && r.transport !== 'stdio') void drop(id).catch(() => {});
    }
  });

  async function fail(id: string, error: unknown, hint = ''): Promise<never> {
    await drop(id);
    // The SDK's OAuth error that reached here unread: its status and code, never its raw body.
    if (!(error instanceof McpConnectError)) {
      const auth = authFailureOf(error);
      if (auth)
        error = new McpConnectError(
          auth.rejected
            ? `The server rejected the sign-in${reasonTail(auth)}.`
            : `The server's sign-in answered with an error${reasonTail(auth)}.`,
          auth.rejected ? 'needs_auth' : 'failed',
          { cause: error, authReason: auth.reason },
        );
    }
    const reason = error instanceof McpConnectError ? error.reason : 'failed';
    let message = withoutRawBody(error instanceof Error ? error.message : String(error));
    // A sign-in or key turned down says which and what to do about it, wherever it shows (a
    // card, a dashboard, a chat). A key that was never saved keeps its own words.
    if (reason === 'needs_auth' && !secretsNamedIn(message).length) {
      const r = row(id);
      if (r) {
        const why = error instanceof McpConnectError ? error.authReason : null;
        message = authText(r, why, hint);
        error = new McpConnectError(message, 'needs_auth', { cause: error, authReason: why });
      }
    }
    // A server that echoes its own key or token in an error never gets it kept or shown.
    const redacted = await redactSecrets(id, message);
    if (redacted !== message) {
      message = redacted;
      error = new McpConnectError(message, reason);
    }
    setStatus(id, reason, message);
    database.events.append({
      type: 'mcp.failed',
      subjectType: 'mcp_server',
      subjectId: id,
      data: { reason },
    });
    throw error instanceof StruktError ? error : new McpConnectError(message, 'failed', { cause: error });
  }

  /** The text with every secret value of the server (and its OAuth access token) taken out. */
  async function redactSecrets(id: string, text: string): Promise<string> {
    const r = row(id);
    if (!r || !deps.secrets) return text;
    const names = [...secretsOf(id, configOf(r)).map((x) => x.secret), oauthAccessSecret(id)];
    let out = text;
    for (const name of names) {
      const value = await deps.secrets.get(name).catch(() => undefined);
      // Short values would hide ordinary words; real keys and tokens are longer.
      if (value && value.length >= 6) out = out.split(value).join('[secret]');
    }
    return out;
  }

  // Project servers (D18.2): defined in a repo's .strukt/mcp.json, confirmed per Mac.
  const projectsList = () => deps.projects?.() ?? [];
  const projectRef = (projectId: string): McpProjectRef => {
    const p = projectsList().find((x) => x.id === projectId);
    if (!p) throw new StruktError('NOT_FOUND', `There is no project with id ${projectId}.`);
    return p;
  };
  /**
   * The repo's `.strukt/mcp.json`, one entry at a time: an entry that isn't valid is left out
   * and reported, so one typo never hides the rest. A file that can't be read at all is
   * reported too, and never written over.
   */
  const readRepoMcp = (root: string): RepoMcpRead => {
    const empty: RepoMcpRead = { file: { version: 1, servers: {} }, problems: [], error: null, raw: {} };
    const raw = readStruktJson(root, PROJECT_MCP_FILE);
    if (!raw) {
      if (!existsSync(join(root, STRUKT_DIR, PROJECT_MCP_FILE))) return empty;
      return {
        ...empty,
        error: "The repo's .strukt/mcp.json isn't valid JSON. Fix it, then its servers come back.",
      };
    }
    if (raw.version !== 1 || !isPlainObject(raw.servers))
      return {
        ...empty,
        error:
          'The repo\'s .strukt/mcp.json needs "version": 1 and a "servers" object. Fix it, then its servers come back.',
      };
    const out: RepoMcpRead = { ...empty, raw };
    for (const [key, value] of Object.entries(raw.servers)) {
      if (!MCP_SERVER_KEY.test(key)) {
        out.problems.push({ key, reason: 'Its name must use lowercase letters, numbers and dashes.' });
        continue;
      }
      const parsed = ProjectMcpServer.safeParse(value);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const at = issue?.path.length ? `${issue.path.join('.')}: ` : '';
        out.problems.push({ key, reason: `${at}${issue?.message ?? 'Not a valid server entry.'}` });
        continue;
      }
      try {
        configFromRepo(parsed.data);
      } catch (error) {
        const issue = error instanceof z.ZodError ? error.issues[0] : undefined;
        out.problems.push({
          key,
          reason: issue
            ? `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`
            : 'Not a valid server entry.',
        });
        continue;
      }
      out.file.servers[key] = parsed.data;
    }
    return out;
  };
  /** Changes the repo's servers, keeping entries Strukt can't read as they are. */
  const writeRepoMcp = (root: string, change: (servers: Record<string, unknown>) => void) => {
    const current = readRepoMcp(root);
    if (current.error) throw new StruktError('CONFLICT', current.error);
    const servers = { ...(current.raw.servers as Record<string, unknown> | undefined) };
    change(servers);
    if (!Object.keys(servers).length) removeStruktFile(root, PROJECT_MCP_FILE);
    else writeStruktJson(root, PROJECT_MCP_FILE, { ...current.raw, version: 1, servers });
  };
  const entryHash = (entry: ProjectMcpServer) => contentHash(JSON.stringify(sortedJson(entry)));
  /** An entry without `projects` reaches every project of the repo; else only the apps it names. */
  const reaches = (entry: ProjectMcpServer, p: McpProjectRef) => {
    if (!entry.projects?.length) return true;
    const key = appKeyOf(p.appPath);
    return key !== null && entry.projects.includes(key);
  };
  const offFor = (projectId: string) =>
    new Set(
      db
        .select()
        .from(mcpProjectOff)
        .where(eq(mcpProjectOff.projectId, projectId))
        .all()
        .map((r) => r.serverId),
    );
  const secretValues = async (
    id: string,
    config: ServerConfig,
    given: Record<string, string>,
  ): Promise<void> => {
    const needed = secretsOf(id, config);
    const unknown = Object.keys(given).filter((k) => !needed.some((n) => n.name === k));
    if (unknown.length)
      throw new StruktError('INVALID_INPUT', `${unknown.join(', ')} isn't a secret this server takes.`);
    if (needed.length && !deps.secrets)
      throw new StruktError('UNAVAILABLE', 'Secrets can only be saved from the app, where the Keychain is.');
    for (const n of needed)
      if (given[n.name]) await deps.secrets!.set(n.secret, secretValueFor(given[n.name]!, n.prefix));
  };

  /**
   * Saves a server's changed config: its row, and for a project server its entry in the repo's
   * `.strukt/mcp.json` too (a change you then commit), confirmed as it is now.
   */
  function saveConfig(r: McpServerRow, config: ServerConfig, title?: string): void {
    let definitionHash = r.definitionHash;
    if (r.scope === 'project' && r.repoRoot && r.repoKey) {
      const repo = readRepoMcp(r.repoRoot);
      if (repo.error) throw new StruktError('CONFLICT', repo.error);
      const before = repo.file.servers[r.repoKey];
      if (!before)
        throw new StruktError(
          'CONFLICT',
          `${r.displayName} isn't in the repo's .strukt/mcp.json as Strukt can read it. Fix the file first.`,
        );
      // Never write over a teammate's change you haven't looked at.
      if (entryHash(before) !== r.definitionHash)
        throw new StruktError('CONFLICT', `${r.displayName} changed in the repo. Review the change first.`);
      const entry = repoEntryOf(config, {
        title: title ?? before?.title ?? r.displayName,
        ...((before?.registryName ?? r.registryName)
          ? { registryName: before?.registryName ?? r.registryName! }
          : {}),
        ...(before?.projects?.length ? { projects: before.projects } : {}),
      });
      const key = r.repoKey;
      writeRepoMcp(r.repoRoot, (servers) => {
        servers[key] = entry;
      });
      definitionHash = entryHash(entry);
    }
    db.update(mcpServers)
      .set({ config: config as unknown as Record<string, Json>, definitionHash, updatedAt: now() })
      .where(eq(mcpServers.id, r.id))
      .run();
  }

  /** Every server a project can use, with where it comes from and whether it is off there. */
  /** A server that reaches the project, is on there and whose repo entry you confirmed. */
  function mustReach(projectId: string, serverId: string): void {
    const s = serversFor(projectId).find((x) => x.id === serverId);
    if (!s) throw new StruktError('NOT_FOUND', `${serverId} doesn't reach this project.`);
    if (s.off) throw new StruktError('CONFLICT', `${s.displayName} is turned off for this project.`);
    if (s.repoState !== 'ok')
      throw new StruktError('CONFLICT', `${s.displayName} changed in the repo. Confirm it again first.`);
  }

  function serversFor(projectId: string): ProjectServerView[] {
    const p = projectRef(projectId);
    const off = offFor(projectId);
    const { file, error, problems } = readRepoMcp(p.repoPath);
    const out: ProjectServerView[] = [];
    for (const r of db.select().from(mcpServers).all()) {
      if (r.scope === 'app') {
        out.push({ ...view(r), from: 'app', off: off.has(r.id), repoState: 'ok' });
        continue;
      }
      if (r.repoRoot !== p.repoPath || !r.repoKey) continue;
      const entry = file.servers[r.repoKey];
      if (!entry) {
        // An entry Strukt can't read is not a removed one: it waits until the file is fixed.
        const unreadable = error !== null || problems.some((x) => x.key === r.repoKey);
        if (r.projectId === projectId || unreadable)
          out.push({
            ...view(r),
            from: 'project',
            off: off.has(r.id),
            repoState: unreadable ? 'unreadable' : 'removed',
          });
        continue;
      }
      if (!reaches(entry, p)) continue;
      out.push({
        ...view(r),
        from: entry.projects?.length || p.appPath === '.' ? 'project' : 'repo',
        off: off.has(r.id),
        repoState: entryHash(entry) === r.definitionHash ? 'ok' : 'changed',
      });
    }
    return out;
  }

  /**
   * The rows an agent session reaches: every enabled one you confirmed that reaches its project
   * (app-wide ones, the project's, its whole repo's), minus the ones the project turned off and
   * repo entries that changed since you confirmed them. Without a project, the app-wide ones.
   */
  function agentRows(projectId?: string): McpServerRow[] {
    const rows =
      projectId && projectsList().some((p) => p.id === projectId)
        ? serversFor(projectId)
            .filter((s) => !s.off && s.repoState === 'ok')
            .map((s) => must(s.id))
        : db.select().from(mcpServers).where(eq(mcpServers.scope, 'app')).all();
    return rows.filter(offeredToAgents);
  }

  /** Takes a server off this Mac: its connection, secrets, per-project switches and row. */
  async function forget(r: McpServerRow): Promise<void> {
    await drop(r.id);
    for (const s of secretsOf(r.id, configOf(r))) await deps.secrets?.delete(s.secret);
    if (isRemote(configOf(r))) {
      await deps.secrets?.delete(oauthSecret(r.id));
      await deps.secrets?.delete(oauthAccessSecret(r.id));
    }
    db.delete(mcpProjectOff).where(eq(mcpProjectOff.serverId, r.id)).run();
    db.delete(mcpServers).where(eq(mcpServers.id, r.id)).run();
    syncProviders();
  }

  /** The names in a repo's `.strukt/mcp.json`, valid or not. */
  const repoKeys = (root: string): Set<string> => {
    const { raw } = readRepoMcp(root);
    return new Set(isPlainObject(raw.servers) ? Object.keys(raw.servers) : []);
  };

  /** What a repo's `.strukt/mcp.json` has, as text a recommendation is matched against. */
  const repoWords = (root: string): string[] =>
    Object.entries(readRepoMcp(root).file.servers).map(([key, entry]) => {
      let command = '';
      try {
        command = commandLine(configFromRepo(entry));
      } catch {
        // Its key and title are enough.
      }
      return `${key} ${entry.title ?? ''} ${entry.registryName ?? ''} ${command}`.toLowerCase();
    });

  const safeSignals = (root: string, appPath?: string) => {
    try {
      return repoSignals(root, appPath);
    } catch {
      return [];
    }
  };

  /** The project whose repo a lookup reads: the one given, the server's own, else every one. */
  function lookupProjects(r: McpServerRow, projectId?: string): McpProjectRef[] {
    if (projectId) return [projectRef(projectId)];
    const all = projectsList();
    const own = r.projectId ? all.find((p) => p.id === r.projectId) : undefined;
    if (own) return [own];
    if (r.repoRoot) return all.filter((p) => p.repoPath === r.repoRoot).slice(0, 1);
    const seen = new Set<string>();
    return all.filter((p) => !seen.has(p.repoPath) && seen.add(p.repoPath));
  }

  const host = {
    /** Mapped messaging servers, as message sources for the people inbox. */
    messageSources: (): McpMessageSource[] => [...messaging.values()],
    list(): McpServerView[] {
      return db.select().from(mcpServers).all().map(view);
    },

    /** A server's saved config (secrets only named), for exporting your settings. */
    configOf(id: string): ServerConfig | undefined {
      const r = row(id);
      return r ? configOf(r) : undefined;
    },

    get(id: string): McpServerView {
      return view(must(id));
    },

    /**
     * A server's icon from its website (a data: URL), or null. Only the website is asked, and
     * never while offline or in low-bandwidth mode; icons are cached and refreshed weekly.
     */
    async icon(id: string): Promise<{ id: string; icon: string | null }> {
      const r = must(id);
      if (!deps.icons) return { id, icon: null };
      return { id, icon: await deps.icons.resolve(configOf(r)).catch(() => null) };
    },

    /**
     * The icon of a service that isn't connected (Discover, a recommendation): from its
     * website, remote address or package (`siteConfig`). The same cache and rules as `icon`.
     */
    async siteIcon(site: string): Promise<{ site: string; icon: string | null }> {
      const config = siteConfig(site);
      if (!config || !deps.icons) return { site, icon: null };
      return { site, icon: await deps.icons.resolve(config).catch(() => null) };
    },

    /**
     * MCP servers set up in other apps on this Mac, with their exact commands or URLs. Reads
     * their config files and runs nothing; secret values are named, never returned.
     */
    importScan(): ScanResult {
      const { servers, unreadable, looked } = scanForImport({
        ...(deps.importFiles ? { files: deps.importFiles } : {}),
        taken: (id) => Boolean(row(id)),
      });
      // Shown to you and to Home's model: credentials in arguments and URLs stay hidden.
      return maskScan({ servers, unreadable, looked });
    },

    /**
     * Adds the servers you picked from the scan, after you saw each one's command or URL. Their
     * secret values are read from the other app's file again and go to the Keychain only.
     */
    async importFound(input: z.input<typeof ImportPickInput>): Promise<{
      added: McpServerView[];
      failed: { name: string; reason: string }[];
    }> {
      const { picks } = ImportPickInput.parse(input);
      const scan = scanForImport({
        ...(deps.importFiles ? { files: deps.importFiles } : {}),
        taken: (id) => Boolean(row(id)),
      });
      const added: McpServerView[] = [];
      const failed: { name: string; reason: string }[] = [];
      for (const pick of picks) {
        const found = scan.servers.find((s) => s.source === pick.source && s.name === pick.name);
        if (!found) {
          failed.push({ name: pick.name, reason: 'It is no longer in that file.' });
          continue;
        }
        if (found.problem || found.added) {
          failed.push({ name: pick.name, reason: found.problem ?? 'It is set up already.' });
          continue;
        }
        const values = scan.secretValues.get(`${pick.source}:${pick.name}`) ?? {};
        try {
          const view = await host.add({
            id: found.id,
            displayName: found.displayName,
            source: 'manual',
            config: found.config,
            secrets: values,
            confirmed: true,
          });
          added.push(pick.category ? host.setCategory({ id: view.id, category: pick.category }) : view);
        } catch (error) {
          failed.push({ name: pick.name, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      return { added, failed };
    },

    /** What adding this server would run, for you to confirm. Runs nothing. */
    preview(input: z.input<typeof PreviewServerInput>): McpPreview {
      const data = PreviewServerInput.parse(input);
      const id = data.id ?? freeId(slugFor(data.registryName ?? data.displayName));
      const shown = previewOf(id, data.displayName, data.source, data.config);
      const out: McpPreview = {
        ...shown,
        taken: Boolean(row(id)),
        publisher:
          data.config.transport === 'api'
            ? null
            : mcpPublisherLine(
                serverOriginOf(
                  {
                    displayName: data.displayName,
                    id,
                    registryName: data.registryName ?? null,
                    transport: data.config.transport,
                    command: shown.command,
                    repository: data.repository ?? null,
                  },
                  mcpServiceOf({ names: [data.displayName, id, data.registryName, shown.command] })?.name ??
                    null,
                  foundLookups(),
                ),
                data.repository,
              ),
      };
      if (!data.projectId) return out;
      // The repo has this name already: offer Replace or another name, never a dead end (UF-021).
      const keys = repoKeys(projectRef(data.projectId).repoPath);
      if (!keys.has(id)) return out;
      return { ...out, repoTaken: true, otherId: freeId(id, keys) };
    },

    /**
     * Saves the server after you confirmed its exact command or URL, its secrets to the
     * Keychain, then checks it: starts it once and lists its tools.
     */
    async add(input: AddServerInput): Promise<McpServerView> {
      const data = AddServerInput.parse(input);
      if (data.id && isReservedServerId(data.id))
        throw new StruktError('INVALID_INPUT', `${data.id} is the name of Strukt's own tools. Pick another.`);
      const id = data.id ?? freeId(slugFor(data.registryName ?? data.displayName));
      // Replacing the repo's entry: the server confirmed from it on this Mac goes with it.
      const replaced =
        data.projectId && data.replaceRepo
          ? db
              .select()
              .from(mcpServers)
              .where(
                and(eq(mcpServers.repoRoot, projectRef(data.projectId).repoPath), eq(mcpServers.repoKey, id)),
              )
              .get()
          : undefined;
      const existing = row(id);
      const fromThisRepo =
        existing &&
        data.projectId &&
        existing.repoRoot === projectRef(data.projectId).repoPath &&
        existing.repoKey === id;
      if (existing && !fromThisRepo)
        throw new StruktError('CONFLICT', `A server called ${id} is set up already.`);
      // For a project: the definition goes to the repo's .strukt/mcp.json first.
      let repo: { root: string; hash: string } | null = null;
      if (data.projectId) {
        const p = projectRef(data.projectId);
        const current = readRepoMcp(p.repoPath);
        if (current.error) throw new StruktError('CONFLICT', current.error);
        if (isPlainObject(current.raw.servers) && id in current.raw.servers && !data.replaceRepo)
          throw new StruktError(
            'CONFLICT',
            `The repo's .strukt/mcp.json already has ${id}. Replace the repo's ${id}, or add this one under another name.`,
          );
        if (replaced) await forget(replaced);
        const app = appKeyOf(p.appPath);
        const entry = repoEntryOf(data.config, {
          title: data.displayName,
          ...(data.registryName ? { registryName: data.registryName } : {}),
          ...(app ? { projects: [app] } : {}),
        });
        await secretValues(id, data.config, data.secrets);
        writeRepoMcp(p.repoPath, (servers) => {
          servers[id] = entry;
        });
        repo = { root: p.repoPath, hash: entryHash(entry) };
      } else await secretValues(id, data.config, data.secrets);
      db.insert(mcpServers)
        .values({
          id,
          displayName: data.displayName,
          source: data.source,
          registryName: data.registryName ?? null,
          transport: data.config.transport,
          config: data.config as unknown as Record<string, Json>,
          confirmedAt: now(),
          ...(repo
            ? {
                scope: 'project' as const,
                projectId: data.projectId!,
                repoRoot: repo.root,
                repoKey: id,
                definitionHash: repo.hash,
              }
            : {}),
        })
        .run();
      database.events.append({
        type: 'mcp.added',
        subjectType: 'mcp_server',
        subjectId: id,
        data: { source: data.source, transport: data.config.transport, command: commandLine(data.config) },
      });
      await host.check({ id }).catch(() => {});
      return view(must(id));
    },

    /**
     * Changes a server you added, with the same form as adding it (UF-013): its name, command or
     * address, variables and headers, and new values for its secrets. A project server's entry
     * in the repo's `.strukt/mcp.json` changes too (a change you then commit). Secrets it no
     * longer names leave the Keychain. Then it is checked again.
     */
    async update(input: z.input<typeof UpdateServerInput>): Promise<McpServerView> {
      const data = UpdateServerInput.parse(input);
      const r = must(data.id);
      const before = configOf(r);
      if ((before.transport === 'api') !== (data.config.transport === 'api'))
        throw new StruktError(
          'INVALID_INPUT',
          before.transport === 'api'
            ? `${r.displayName} is an API source. Change it in its own form.`
            : `${r.displayName} is an MCP server. Add an API source on its own.`,
        );
      const next = data.config;
      const kept = secretsOf(r.id, next);
      const unknown = Object.keys(data.secrets).filter((k) => !kept.some((n) => n.name === k));
      if (unknown.length)
        throw new StruktError('INVALID_INPUT', `${unknown.join(', ')} isn't a secret this server takes.`);
      if (Object.keys(data.secrets).length && !deps.secrets)
        throw new StruktError(
          'UNAVAILABLE',
          'Secrets can only be saved from the app, where the Keychain is.',
        );
      const displayName = data.displayName ?? r.displayName;
      const changed = JSON.stringify(sortedJson(before)) !== JSON.stringify(sortedJson(next));
      await drop(r.id);
      if (changed || displayName !== r.displayName) saveConfig(r, next, displayName);
      for (const old of secretsOf(r.id, before))
        if (!kept.some((k) => k.secret === old.secret)) await deps.secrets?.delete(old.secret);
      for (const k of kept)
        if (data.secrets[k.name])
          await deps.secrets!.set(k.secret, secretValueFor(data.secrets[k.name]!, k.prefix));
      db.update(mcpServers)
        .set({ displayName, transport: next.transport, updatedAt: now() })
        .where(eq(mcpServers.id, r.id))
        .run();
      database.events.append({
        type: 'mcp.updated',
        subjectType: 'mcp_server',
        subjectId: r.id,
        data: { transport: next.transport, command: commandLine(next) },
      });
      await host.check({ id: r.id }).catch(() => {});
      return view(must(r.id));
    },

    /** Stops using the server: its connection closes and its secrets leave the Keychain. */
    async remove(input: z.input<typeof RemoveServerInput>): Promise<void> {
      const { id, fromRepo } = RemoveServerInput.parse(input);
      const r = must(id);
      await drop(id);
      // The repo file first: when it can't be written, nothing is removed.
      if (fromRepo && r.repoRoot && r.repoKey) {
        const key = r.repoKey;
        writeRepoMcp(r.repoRoot, (servers) => {
          delete servers[key];
        });
      }
      await forget(r);
      // Shown in one place only (UF-021): an entry kept in the repo doesn't wait for you again,
      // and the repo's files don't recommend it again.
      if (r.repoRoot && r.repoKey && !fromRepo)
        db.insert(mcpDismissed)
          .values({ key: repoDismissKey(r.repoRoot, r.repoKey) })
          .onConflictDoNothing()
          .run();
      const roots = r.repoRoot ? [r.repoRoot] : [...new Set(projectsList().map((p) => p.repoPath))];
      const names = `${r.id} ${r.displayName} ${r.registryName ?? ''} ${r.repoKey ?? ''}`.toLowerCase();
      for (const root of roots)
        for (const signal of safeSignals(root))
          if (names.includes(signal.search))
            db.insert(mcpDismissed)
              .values({ key: `${root}:${signal.search}` })
              .onConflictDoNothing()
              .run();
      database.events.append({
        type: 'mcp.removed',
        subjectType: 'mcp_server',
        subjectId: id,
        data: { fromRepo },
      });
    },

    /** Off: agents don't get it and nothing calls it. Its config and secrets are kept. */
    async setEnabled(input: z.input<typeof SetEnabledInput>): Promise<McpServerView> {
      const { id, enabled } = SetEnabledInput.parse(input);
      must(id);
      if (!enabled) await drop(id);
      db.update(mcpServers).set({ enabled, updatedAt: now() }).where(eq(mcpServers.id, id)).run();
      syncProviders();
      return view(must(id));
    },

    /** Saves a new value for one of its secrets (a renewed token) and checks it again. */
    async setSecret(input: z.input<typeof SetSecretInput>): Promise<McpServerView> {
      const { id, name, value } = SetSecretInput.parse(input);
      const r = must(id);
      const secret = secretsOf(id, configOf(r)).find((s) => s.name === name);
      if (!secret) throw new StruktError('INVALID_INPUT', `${r.displayName} has no secret called ${name}.`);
      if (!deps.secrets)
        throw new StruktError(
          'UNAVAILABLE',
          'Secrets can only be saved from the app, where the Keychain is.',
        );
      await deps.secrets.set(secret.secret, secretValueFor(value, secret.prefix));
      await drop(id);
      await host.check({ id }).catch(() => {});
      return view(must(id));
    },

    /**
     * Adds a secret to a server you set up: a header (an `Authorization` token, `Bearer ` by
     * default) for a server with an address, or a variable for one that runs here. The way in
     * when a sign-in through the browser can't work. The value goes to the Keychain; a project
     * server's entry in the repo names it.
     */
    async addSecret(input: z.input<typeof AddSecretInput>): Promise<McpServerView> {
      const data = AddSecretInput.parse(input);
      const r = must(data.id);
      if (!deps.secrets)
        throw new StruktError(
          'UNAVAILABLE',
          'Secrets can only be saved from the app, where the Keychain is.',
        );
      const config = configOf(r);
      let next: ServerConfig;
      if (config.transport === 'api') {
        // An API source takes another secret header, kept out of its plain headers.
        const name = z
          .string()
          .regex(/^[A-Za-z0-9-]{1,64}$/, `${data.name} isn't a header name. Use letters, digits and dashes.`)
          .parse(data.name);
        const known = apiSecretSlots(config).some((x) => x.name.toLowerCase() === name.toLowerCase());
        const headers = Object.fromEntries(
          Object.entries(config.headers).filter(([h]) => h.toLowerCase() !== name.toLowerCase()),
        );
        next = known ? config : { ...config, headers, secretHeaders: [...config.secretHeaders, name] };
      } else if (config.transport === 'stdio') {
        const name = z
          .string()
          .regex(
            /^[A-Za-z_][A-Za-z0-9_]{0,63}$/,
            `${data.name} isn't a variable name. Use letters, digits and _.`,
          )
          .parse(data.name);
        const env = { ...config.env };
        delete env[name];
        next = {
          ...config,
          env,
          secretEnv: config.secretEnv.includes(name) ? config.secretEnv : [...config.secretEnv, name],
        };
      } else {
        const name = z
          .string()
          .regex(/^[A-Za-z0-9-]{1,64}$/, `${data.name} isn't a header name. Use letters, digits and dashes.`)
          .parse(data.name);
        const prefix = data.prefix ?? defaultPrefixFor(name);
        const headers = Object.fromEntries(
          Object.entries(config.headers).filter(([h]) => h.toLowerCase() !== name.toLowerCase()),
        );
        next = {
          ...config,
          headers,
          secretHeaders: [
            ...config.secretHeaders.filter((h) => h.name.toLowerCase() !== name.toLowerCase()),
            { name, ...(prefix ? { prefix } : {}) },
          ],
        };
      }
      next = ServerConfig.parse(next);
      const secret = secretsOf(r.id, next).find((s) => s.name.toLowerCase() === data.name.toLowerCase())!;
      saveConfig(r, next);
      await deps.secrets.set(secret.secret, secretValueFor(data.value, secret.prefix));
      await drop(r.id);
      await host.check({ id: r.id }).catch(() => {});
      return view(must(r.id));
    },

    /** Starts (or reaches) the server and lists its tools. */
    async check(input: z.input<typeof ServerIdInput>): Promise<McpServerView> {
      const { id } = ServerIdInput.parse(input);
      await drop(id);
      try {
        const conn = await connection(id);
        const tools = await conn.listTools();
        const resources = await conn.listResources().catch(() => []);
        // An API source's GET is tried once, so a wrong address or key shows now, not on a
        // dashboard later. Another method is never called to check it.
        const config = configOf(must(id));
        if (config.transport === 'api' && config.method === 'GET') {
          const tried = await conn.callTool(API_TOOL, {});
          if (tried.isError) throw new McpConnectError(tried.text, 'failed');
        }
        // Connected, with a note when it lists more tools than Strukt reads.
        const note = tools.more
          ? `${must(id).displayName} lists more tools than Strukt reads. Only the first ${tools.length} reach dashboards and mappings.`
          : null;
        setStatus(id, 'connected', note, {
          tools: [...tools] as unknown as Json[],
          resources: resources as unknown as Json[],
          about: (conn.server ?? null) as unknown as Record<string, Json> | null,
        });
      } catch (error) {
        await fail(id, error);
      }
      // A tracker is mapped as part of connecting, so its items reach Work without a detour.
      await autoMap(id).catch(() => {});
      return view(must(id));
    },

    /** The tools as last listed, with their argument schemas. */
    tools(input: z.input<typeof ServerIdInput>): McpTool[] {
      return toolsOf(must(ServerIdInput.parse(input).id));
    },

    /**
     * Calls one tool (mapped providers do this). A sign-in the server turns down, or a server
     * that stops answering, marks it; the tool's own errors are thrown in its words.
     */
    async call(
      id: string,
      tool: string,
      args: Record<string, unknown>,
      options: McpHostCallOptions = {},
    ): Promise<McpToolResult> {
      // Off is your switch, not the server failing: it stays as it was.
      mustBeOn(id);
      const result = await bounded(id, options, async (signal, timeoutMs) =>
        (await connection(id)).callTool(tool, args, { signal, timeoutMs }),
      );
      // A tool's own error is the tool's answer ("Issue #401 not found"), never the server's
      // sign-in: that one comes from the transport, as an HTTP status (see plainError).
      // Some servers answer a missing key with a short error text and no error flag.
      const shortAnswer = !result.isError && result.structured === undefined && result.text.length <= 500;
      if (shortAnswer && looksLikeAuthError(result.text))
        return fail(id, new McpConnectError('The server turned the key down.', 'needs_auth'), result.text);
      if (result.isError) {
        // A tool that answers "unauthorized" or "invalid API key": the key is the problem, not
        // the call. The server shows No key set or Update key, and the chat offers the field.
        if (looksLikeAuthError(result.text))
          return fail(id, new McpConnectError('The server turned the key down.', 'needs_auth'), result.text);
        throw new StruktError('UNAVAILABLE', `${must(id).displayName} said: ${result.text.slice(0, 300)}`);
      }
      if (must(id).status !== 'connected') setStatus(id, 'connected', null);
      return result;
    },

    /**
     * The servers an agent session gets: every enabled one you confirmed that reaches its
     * project (app-wide ones, the project's, its whole repo's), minus the ones the project
     * turned off and repo servers whose entry changed since you confirmed it. Without a project,
     * the app-wide ones. Secrets stay names; the agent provider reads them when it starts.
     */
    agentServers(projectId?: string): Record<string, McpServerSpec> {
      return Object.fromEntries(
        agentRows(projectId)
          // API sources are served by Strukt itself (agentApiSources): their keys never reach an
          // agent session (ADR 0028).
          .filter((r) => r.transport !== 'api')
          .map((r) => [r.id, agentSpec(r.id, configOf(r))]),
      );
    },

    /**
     * The API sources an agent may call, through tools Strukt runs in its own process (ADR 0028):
     * the same reach as `agentServers` (a project's only in that project, app-wide ones
     * everywhere, Home only app-wide ones), enabled, confirmed and not turned down or failing.
     * No key is in what this gives: each call runs here, in `callApiSource`.
     */
    agentApiSources(projectId?: string): AgentApiSource[] {
      return agentRows(projectId)
        .filter((r) => r.transport === 'api')
        .map((r) => {
          const config = configOf(r) as ApiConfig;
          return {
            id: r.id,
            name: r.displayName,
            method: config.method,
            request: apiRequestLine(config),
            readOnly: config.method === 'GET',
            description: toolsOf(r)[0]?.description ?? apiToolOf(r.displayName, config).description,
          };
        });
    },

    /**
     * Calls an API source for an agent, as its tool: only one that `agentApiSources` offers for
     * this project now (it may have been turned off, removed or turned down since the session
     * began). The guard, the limits and the redaction are the host's own, unchanged. A call that
     * can change things (not GET) only comes here after you allowed it.
     */
    async callApiSource(
      id: string,
      args: Record<string, unknown>,
      projectId?: string,
    ): Promise<McpToolResult> {
      const source = host.agentApiSources(projectId).find((s) => s.id === id);
      if (!source) {
        const r = row(id);
        throw new StruktError(
          'NOT_FOUND',
          r && r.transport === 'api'
            ? `${r.displayName} isn't connected for this chat now. Its card in Settings › Connections says why.`
            : `There is no API source called ${id} here.`,
        );
      }
      return host.call(id, API_TOOL, args);
    },

    /**
     * What the agent is told about the servers it gets (`agentServers` with the same project):
     * for each, the tools that only read and the ones that change things and ask first, from its
     * profile. Empty when it gets none.
     */
    agentInstructions(projectId?: string): string {
      const ids = Object.keys(host.agentServers(projectId));
      if (!ids.length) return '';
      const blocks = ids.map((id) => {
        const r = must(id);
        return profileInstructions(
          id,
          r.displayName,
          profileOf(toolsOf(r), resourcesOf(r), { name: r.displayName }),
        );
      });
      return [
        'MCP servers in this session. Use only the tools listed here; a server has nothing else. Tools that change things ask the user first.',
        ...blocks,
      ].join('\n\n');
    },

    /**
     * The full tool names (`mcp__<server>__<tool>`) of the servers `agentServers` gives this
     * project, by what they may do in a chat without a space: `reads` only read (the profile's
     * marks) and run at once, `asks` change things or aren't marked, and ask first.
     */
    agentToolTiers(projectId?: string): { reads: string[]; asks: string[] } {
      const reads: string[] = [];
      const asks: string[] = [];
      for (const id of Object.keys(host.agentServers(projectId))) {
        const r = must(id);
        const p = profileOf(toolsOf(r), resourcesOf(r), { name: r.displayName });
        reads.push(...p.reads.map((t) => `mcp__${id}__${t.name}`));
        asks.push(...[...p.lookups, ...p.writes].map((t) => `mcp__${id}__${t.name}`));
      }
      return { reads, asks };
    },

    /**
     * What a server gives you, from its tools and resources as last listed: its category, reads
     * and changes, lookups, operations, what a dashboard can read and how it signs in. Calls
     * nothing on the server and uses no AI.
     */
    async profile(input: z.input<typeof ServerIdInput>): Promise<McpServerProfile> {
      const r = must(ServerIdInput.parse(input).id);
      const config = configOf(r);
      const about = (r.about ?? {}) as { title?: unknown; description?: unknown; instructions?: unknown };
      const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
      let signIn: ProfileSignIn;
      if (config.transport === 'api') {
        const names = apiSecretSlots(config).map((x) => x.name);
        signIn = { kind: names.length ? 'header' : 'none', secrets: names, scopes: [] };
      } else if (config.transport === 'stdio')
        signIn = {
          kind: config.secretEnv.length ? 'env' : 'none',
          secrets: [...config.secretEnv],
          scopes: [],
        };
      else if (config.oauth)
        signIn = {
          kind: 'oauth',
          secrets: config.secretHeaders.map((h) => h.name),
          scopes: deps.secrets ? await grantedScopes(r.id, deps.secrets).catch(() => []) : [],
        };
      else
        signIn = {
          kind: config.secretHeaders.length ? 'header' : 'none',
          secrets: config.secretHeaders.map((h) => h.name),
          scopes: [],
        };
      const profile = profileOf(toolsOf(r), resourcesOf(r), {
        name: `${r.displayName} ${r.registryName ?? ''}`.trim(),
        description: str(about.description) ?? str(about.instructions),
        signIn,
      });
      const service =
        config.transport === 'api'
          ? null
          : mcpServiceOf({
              names: [
                r.displayName,
                r.id,
                r.registryName,
                str(about.title),
                config.transport === 'stdio' ? [config.command, ...config.args].join(' ') : config.url,
              ],
              category: profile.category,
            });
      return {
        ...profile,
        id: r.id,
        displayName: r.displayName,
        title: str(about.title),
        checkedAt: r.checkedAt,
        service,
        origin:
          config.transport === 'api'
            ? null
            : serverOriginOf(
                {
                  displayName: r.displayName,
                  id: r.id,
                  registryName: r.registryName,
                  transport: config.transport,
                  command: commandLine(config),
                },
                service?.name ?? null,
                foundLookups(),
              ),
      };
    },

    /** Every server a project can use: from the app, the project and its whole repo (D18.2). */
    forProject(input: z.input<typeof ProjectServersInput>): {
      servers: ProjectServerView[];
      pending: RepoServerPending[];
      /** Entries of the repo's `.strukt/mcp.json` that aren't valid, so you can fix them. */
      problems: RepoMcpProblem[];
      /** The repo's `.strukt/mcp.json` can't be read at all. */
      fileError: string | null;
    } {
      const { projectId } = ProjectServersInput.parse(input);
      const { problems, error } = readRepoMcp(projectRef(projectId).repoPath);
      return {
        servers: serversFor(projectId),
        pending: host.pendingFromRepo(projectId),
        problems,
        fileError: error,
      };
    },

    serversFor,

    /**
     * Calls a tool of a server as one project uses it (dashboards, D18.5): only a server that
     * reaches the project, is on there and whose repo entry is the one you confirmed.
     */
    /**
     * Samples an API source once and says what it returns: where its rows are, each field's path
     * and type, a few rows, and why there is nothing to chart when there isn't (ADR 0028). Saves
     * nothing. Only a GET is sampled: another method can change things, so it waits for your allow
     * on a dashboard. The sign-in is never in what comes back.
     */
    async discover(
      input: z.input<typeof DiscoverInput>,
    ): Promise<ApiDiscovery & { id: string; displayName: string }> {
      const { id, projectId } = DiscoverInput.parse(input);
      if (projectId) mustReach(projectId, id);
      const r = must(id);
      const config = configOf(r);
      if (config.transport !== 'api')
        throw new StruktError('INVALID_INPUT', `${r.displayName} is an MCP server. Read its tools instead.`);
      if (config.method !== 'GET')
        throw new StruktError(
          'CONFLICT',
          `${config.method} can change things, so Strukt doesn't sample it. Allow the call on a dashboard first.`,
        );
      const result = await host.call(id, API_TOOL, {});
      return {
        id,
        displayName: r.displayName,
        ...discoverRows(result.structured, result.text, isMore(result.structured)),
      };
    },

    async callFor(
      projectId: string,
      serverId: string,
      tool: string,
      args: Record<string, unknown>,
      options?: McpHostCallOptions,
    ): Promise<McpToolResult> {
      mustReach(projectId, serverId);
      return host.call(serverId, tool, args, options);
    },

    /**
     * Reads one resource of a server (`resources/read`, dashboards' resource sources). Reading
     * changes nothing on the server. A sign-in it turns down, or a server that stops answering,
     * marks it, as a call does.
     */
    async readResource(id: string, uri: string, options: McpHostCallOptions = {}): Promise<McpResourceRead> {
      mustBeOn(id);
      const result = await bounded(id, options, async (signal, timeoutMs) =>
        (await connection(id)).readResource(uri, { signal, timeoutMs }),
      );
      if (must(id).status !== 'connected') setStatus(id, 'connected', null);
      return result;
    },

    /** Reads a resource of a server as one project uses it: the same rules as `callFor`. */
    async readResourceFor(
      projectId: string,
      serverId: string,
      uri: string,
      options?: McpHostCallOptions,
    ): Promise<McpResourceRead> {
      mustReach(projectId, serverId);
      return host.readResource(serverId, uri, options);
    },

    /**
     * Servers the repo's `.strukt/mcp.json` defines for this project that you haven't confirmed
     * on this Mac, or whose entry changed since. Nothing runs before you confirm.
     */
    pendingFromRepo(projectId: string): RepoServerPending[] {
      const p = projectRef(projectId);
      const { file } = readRepoMcp(p.repoPath);
      const rows = db.select().from(mcpServers).where(eq(mcpServers.repoRoot, p.repoPath)).all();
      const out: RepoServerPending[] = [];
      const dismissed = new Set(
        db
          .select()
          .from(mcpDismissed)
          .all()
          .map((d) => d.key),
      );
      for (const [key, entry] of Object.entries(file.servers)) {
        if (!reaches(entry, p)) continue;
        const r = rows.find((x) => x.repoKey === key);
        if (r && r.definitionHash === entryHash(entry)) continue;
        // "Not for me": a new server you dismissed stays hidden; a changed one still asks.
        if (!r && dismissed.has(repoDismissKey(p.repoPath, key))) continue;
        let config: ServerConfig;
        try {
          config = configFromRepo(entry);
        } catch {
          continue;
        }
        const name = entry.title ?? key;
        const id = r?.id ?? freeId(key);
        out.push({
          key,
          displayName: name,
          reason: r ? 'changed' : 'new',
          dismissKey: repoDismissKey(p.repoPath, key),
          preview: previewOf(id, name, 'repo', config),
          hash: entryHash(entry),
          secrets: secretsOf(id, config).map((s) => s.name),
          oauth: isRemote(config) && config.oauth,
        });
      }
      return out;
    },

    /** Confirms a server from the repo's `.strukt/mcp.json` on this Mac, then checks it. */
    async confirmFromRepo(input: z.input<typeof ConfirmRepoServerInput>): Promise<McpServerView> {
      const data = ConfirmRepoServerInput.parse(input);
      const p = projectRef(data.projectId);
      const entry = readRepoMcp(p.repoPath).file.servers[data.key];
      if (!entry || !reaches(entry, p))
        throw new StruktError('NOT_FOUND', `The repo's .strukt/mcp.json has no ${data.key} for ${p.name}.`);
      if (entryHash(entry) !== data.hash)
        throw new StruktError(
          'CONFLICT',
          `${entry.title ?? data.key} changed in the repo's .strukt/mcp.json since you looked. Review it again.`,
        );
      const config = configFromRepo(entry);
      const existing = db
        .select()
        .from(mcpServers)
        .where(and(eq(mcpServers.repoRoot, p.repoPath), eq(mcpServers.repoKey, data.key)))
        .get();
      const id = existing?.id ?? freeId(data.key);
      await secretValues(id, config, data.secrets);
      const values = {
        displayName: entry.title ?? data.key,
        registryName: entry.registryName ?? null,
        transport: config.transport,
        config: config as unknown as Record<string, Json>,
        confirmedAt: now(),
        definitionHash: entryHash(entry),
        updatedAt: now(),
      };
      if (existing) {
        await drop(id);
        db.update(mcpServers).set(values).where(eq(mcpServers.id, id)).run();
      } else
        db.insert(mcpServers)
          .values({
            id,
            source: 'repo',
            scope: 'project',
            projectId: p.id,
            repoRoot: p.repoPath,
            repoKey: data.key,
            ...values,
          })
          .run();
      database.events.append({
        type: 'mcp.added',
        subjectType: 'mcp_server',
        subjectId: id,
        data: { source: 'repo', transport: config.transport, command: commandLine(config) },
      });
      await host.check({ id }).catch(() => {});
      return view(must(id));
    },

    /** Turns a server off (or on again) for one project only. */
    setForProject(input: z.input<typeof SetForProjectInput>): ProjectServerView {
      const { id, projectId, enabled } = SetForProjectInput.parse(input);
      must(id);
      if (enabled)
        db.delete(mcpProjectOff)
          .where(and(eq(mcpProjectOff.projectId, projectId), eq(mcpProjectOff.serverId, id)))
          .run();
      else db.insert(mcpProjectOff).values({ projectId, serverId: id }).onConflictDoNothing().run();
      const s = serversFor(projectId).find((x) => x.id === id);
      if (!s) throw new StruktError('NOT_FOUND', `${id} doesn't reach this project.`);
      return s;
    },

    /** Its resources and resource templates, as last listed. */
    resources(input: z.input<typeof ServerIdInput>): McpResource[] {
      return (must(ServerIdInput.parse(input).id).resources ?? []) as unknown as McpResource[];
    },

    /**
     * Signs in to a remote server that takes OAuth: its consent page opens in your browser,
     * Strukt registers with the server (or uses its Client ID Metadata Document), and the tokens
     * go to the Keychain. A server added without the sign-in gets it from then on. Then it
     * checks the server.
     */
    async signIn(input: z.input<typeof ServerIdInput>): Promise<McpServerView> {
      const { id } = ServerIdInput.parse(input);
      const r = must(id);
      const config = configOf(r);
      if (config.transport === 'api')
        throw new StruktError(
          'INVALID_INPUT',
          `${r.displayName} is an API source, so it doesn't sign in through the browser. Paste its key in its settings.`,
        );
      if (config.transport === 'stdio')
        throw new StruktError(
          'INVALID_INPUT',
          `${r.displayName} runs on this Mac, so it doesn't sign in through the browser. Give it its secrets in its settings.`,
        );
      if (!deps.secrets || !deps.openUrl)
        throw new StruktError(
          'UNAVAILABLE',
          'Signing in happens in the app, where the Keychain and browser are.',
        );
      await drop(id);
      try {
        await signInToServer({
          serverId: id,
          name: r.displayName,
          url: config.url,
          secrets: deps.secrets,
          openUrl: deps.openUrl,
          onPending: (p) => signingIn.set(id, p),
          ...(deps.clientMetadataUrl ? { clientMetadataUrl: deps.clientMetadataUrl } : {}),
          ...(deps.oauthFetch ? { fetchFn: deps.oauthFetch } : {}),
        });
      } finally {
        signingIn.delete(id);
      }
      if (!config.oauth) saveConfig(must(id), { ...config, oauth: true });
      return host.check({ id });
    },

    /**
     * The consent page of a sign-in waiting for the browser, to open by hand when the browser
     * didn't open (Copy link). Null when no sign-in waits.
     */
    signInLink(input: z.input<typeof ServerIdInput>): { url: string; redirectUri: string } | null {
      const p = signingIn.get(ServerIdInput.parse(input).id);
      return p ? { url: p.url, redirectUri: p.redirectUri } : null;
    },

    /**
     * Finishes a waiting sign-in by hand with the address the browser ended on, for a browser
     * that couldn't reach this Mac. The waiting sign-in then saves the tokens as usual.
     */
    finishSignIn(input: z.input<typeof FinishSignInInput>): { finished: true } {
      const { id, url } = FinishSignInInput.parse(input);
      const p = signingIn.get(id);
      if (!p)
        throw new StruktError(
          'NOT_FOUND',
          `No sign-in to ${must(id).displayName} is waiting. Start it again.`,
        );
      p.finish(url);
      return { finished: true };
    },

    /** Stops a sign-in that waits for the browser (F-004): `mcp.signIn` ends at once. */
    cancelSignIn(input: z.input<typeof ServerIdInput>): { cancelled: boolean } {
      const p = signingIn.get(ServerIdInput.parse(input).id);
      p?.cancel();
      return { cancelled: Boolean(p) };
    },

    /**
     * Keeps signed-in servers' access tokens fresh in the Keychain, for agent sessions that
     * read them when they start (an housekeeping job). A token the server no longer refreshes marks
     * the server as needing a sign-in. Opens no browser.
     */
    async refreshTokens(): Promise<{ refreshed: string[]; needsSignIn: string[] }> {
      const out = { refreshed: [] as string[], needsSignIn: [] as string[] };
      if (!deps.secrets) return out;
      for (const r of db.select().from(mcpServers).all()) {
        const config = configOf(r);
        if (!r.enabled || !isRemote(config) || !config.oauth) continue;
        try {
          // Each server's refresh has its own time, and stops at once on a sleep or a drop:
          // the housekeeping job never waits minutes for a connection that went away.
          const state = await deadline(
            (signal) =>
              refreshServerTokens({
                serverId: r.id,
                url: config.url,
                secrets: deps.secrets!,
                now,
                ...(deps.clientMetadataUrl ? { clientMetadataUrl: deps.clientMetadataUrl } : {}),
                fetchFn: withSignal(deps.oauthFetch ?? fetch, signal),
              }),
            {
              timeoutMs: TOKEN_REFRESH_TIMEOUT_MS,
              signals: [deps.interrupts?.signal()],
              timeoutMessage: `${r.displayName} didn't answer the token refresh in time.`,
            },
          );
          if (state === 'refreshed') out.refreshed.push(r.id);
          if (state === 'needs_sign_in') {
            out.needsSignIn.push(r.id);
            await drop(r.id);
            setStatus(
              r.id,
              'needs_auth',
              `${r.displayName} needs a new sign-in. Sign in again from its card.`,
            );
          }
        } catch {
          // The server is out of reach: its token is refreshed on the next run, or on a call.
        }
      }
      return out;
    },

    /**
     * Services one project uses that an MCP server could connect: signals from its app folder
     * first, then the repo root, minus servers that reach it already and dismissed ones.
     */
    projectRecommendations(input: z.input<typeof ProjectRecommendationsInput>): Recommendation[] {
      const { projectId, includeHidden } = ProjectRecommendationsInput.parse(input);
      const p = projectRef(projectId);
      const dismissed = new Set(
        db
          .select()
          .from(mcpDismissed)
          .all()
          .map((d) => d.key),
      );
      // Shown in one place only (UF-021): never a service connected here or in the repo's file.
      const have = [
        ...serversFor(projectId).map((s) =>
          `${s.id} ${s.displayName} ${s.registryName ?? ''} ${s.command}`.toLowerCase(),
        ),
        ...repoWords(p.repoPath),
      ];
      return repoSignals(p.repoPath, p.appPath).flatMap((signal) => {
        // Not for this project, or dismissed for the whole repo in Settings.
        const key = projectRecommendationKey(projectId, signal.search);
        const hidden = dismissed.has(key) || dismissed.has(`${p.repoPath}:${signal.search}`);
        if ((hidden && !includeHidden) || have.some((h) => h.includes(signal.search))) return [];
        return [
          {
            key,
            project: p.name,
            projectId,
            ...(signal.evidence[0] ? { from: signal.evidence[0].where } : {}),
            ...(includeHidden ? { hidden } : {}),
            repo: p.name,
            service: signal.service,
            category: signal.category,
            search: signal.search,
            title: `${p.name} uses ${signal.service}`,
            detail: `${evidenceText(signal)} ${
              officialServerFor(signal.service, foundLookups())
                ? `${signal.service} has an official MCP server.`
                : 'The registry may list a server for it.'
            }`,
            official: officialServerFor(signal.service, foundLookups()),
            domain: signal.domain,
          },
        ];
      });
    },

    /**
     * Proposes how the category's actions map onto the server's tools: name heuristics, then
     * the small model with argument templates. Nothing uses it until you confirm it.
     */
    async propose(input: z.input<typeof ProposeInput>): Promise<MappingProposal> {
      const { id, category } = ProposeInput.parse(input);
      const r = must(id);
      if (!toolsOf(r).length) await host.check({ id }).catch(() => {});
      const tools = toolsOf(must(id));
      const config = configOf(must(id));
      // A hosted server Strukt knows: its known mapping, as far as its tools match it.
      const known = knownMapping(config.transport === 'stdio' ? null : config.url, tools, category);
      if (known && complete(known, tools))
        return {
          mapping: known,
          sources: Object.fromEntries(Object.keys(known.actions).map((k) => [k, 'known' as const])),
          fit: fitOf(known),
          modelNote: null,
        };
      const proposal = await proposeMapping(category, tools, deps.smallModel?.());
      if (!known) return proposal;
      // The known tools first, the rest as proposed.
      const mapping: Mapping = { category, actions: { ...proposal.mapping.actions, ...known.actions } };
      const sources = { ...proposal.sources };
      for (const k of Object.keys(known.actions)) sources[k] = 'known';
      return { ...proposal, mapping, sources, fit: fitOf(mapping) };
    },

    /**
     * Maps a tracker server now, the way connecting does, with the small model's help when there
     * is one: applied when every action is found, else kept as a proposal you confirm.
     */
    async autoMap(input: z.input<typeof ServerIdInput>): Promise<{
      result: 'mapped' | 'proposed' | 'skipped';
      server: McpServerView;
    }> {
      const { id } = ServerIdInput.parse(input);
      const r = must(id);
      if (!toolsOf(r).length) await host.check({ id }).catch(() => {});
      const result = await autoMap(id, { model: true });
      return { result, server: view(must(id)) };
    },

    /**
     * Maps tracker servers that connected before Strukt mapped them by itself (the daemon calls
     * it at start), from the tools they last listed. Calls nothing.
     */
    async autoMapAll(): Promise<string[]> {
      const mapped: string[] = [];
      for (const r of db.select().from(mcpServers).all()) {
        if (r.mappedAt || r.status !== 'connected' || !r.enabled) continue;
        if ((await autoMap(r.id).catch(() => 'skipped')) === 'mapped') mapped.push(r.id);
      }
      return mapped;
    },

    /** Saves the mapping you confirmed. A usable tracker mapping makes it a tracker provider. */
    confirmMapping(input: z.input<typeof ConfirmMappingInput>): McpServerView {
      const { id, mapping } = ConfirmMappingInput.parse(input);
      const r = must(id);
      const problems = checkMapping(mapping, toolsOf(r));
      if (problems.length) throw new StruktError('INVALID_INPUT', problems.join(' '));
      saveMapping(id, mapping, false);
      return view(must(id));
    },

    /** Sets the category without a mapping (its tools still go to agents as they are). */
    setCategory(input: z.input<typeof SetCategoryInput>): McpServerView {
      const { id, category } = SetCategoryInput.parse(input);
      const r = must(id);
      // The same kind again keeps its mapping (signing in again re-marks the kind).
      if (mappingOf(r)?.category === category && r.category === category) return view(r);
      db.update(mcpServers)
        .set({ category, mapping: null, mappedAt: null, updatedAt: now() })
        .where(eq(mcpServers.id, id))
        .run();
      syncProviders();
      return view(must(id));
    },

    /** Searches the official MCP Registry; each result comes with configs to preview. */
    async search(input: z.input<typeof RegistrySearchInput>): Promise<RegistrySearch> {
      const client = deps.registryClient ?? (deps.registryClient = createRegistryClient());
      const page = await client.search(input);
      // Official servers first, each result labeled with who publishes it (ADR 0040).
      const query = input.query ?? '';
      return {
        ...page,
        servers: rankResults(query, page.servers, { firstPage: !input.cursor, lookups: foundLookups() }),
      };
    },

    /**
     * Reads a service's own docs for its official MCP server with a small AI call, after you
     * agreed to spend it. What it finds is checked before it is shown, and kept per service.
     */
    async lookupOfficial(input: z.input<typeof LookupInput>): Promise<LookupResult> {
      const parsed = LookupInput.parse(input);
      const result = await lookupOfficial(parsed, {
        model: deps.smallModel?.(),
        ...(deps.lookupFetch ? { fetch: deps.lookupFetch } : {}),
        now,
      });
      lookups.set(result);
      return result;
    },

    /** What earlier docs lookups found, per service. */
    officialLookups(): LookupResult[] {
      return lookups.all();
    },

    /**
     * Services your repos use (dependencies, config files, .env.example names) that an MCP
     * server could connect, minus the ones you connected or dismissed.
     */
    recommendations(repos: readonly { name: string; root: string }[]): Recommendation[] {
      const dismissed = new Set(
        db
          .select()
          .from(mcpDismissed)
          .all()
          .map((d) => d.key),
      );
      const have = [
        ...db
          .select()
          .from(mcpServers)
          .all()
          .map((r) =>
            `${r.id} ${r.displayName} ${r.registryName ?? ''} ${commandLine(configOf(r))}`.toLowerCase(),
          ),
        ...repos.flatMap((repo) => repoWords(repo.root)),
      ];
      const out: Recommendation[] = [];
      const seenRoots = new Set<string>();
      for (const repo of repos) {
        if (seenRoots.has(repo.root)) continue;
        seenRoots.add(repo.root);
        for (const signal of repoSignals(repo.root)) {
          const key = `${repo.root}:${signal.search}`;
          if (dismissed.has(key) || have.some((h) => h.includes(signal.search))) continue;
          out.push({
            key,
            repo: repo.name,
            service: signal.service,
            category: signal.category,
            search: signal.search,
            title: `${repo.name} uses ${signal.service}`,
            detail: `${evidenceText(signal)} Connect the ${signal.service} MCP under ${categoryOf(signal.category).label}?`,
            official: officialServerFor(signal.service, foundLookups()),
            domain: signal.domain,
          });
        }
      }
      return out;
    },

    /**
     * Where the variables a server needs are set in the project's env files, across the whole
     * repo (UF-007): the server's secrets, or its service's keys (`RESEND_API_KEY` for Resend).
     * Paths only, never a value. Says every file it looked in, so a missing one is plain.
     */
    envLookup(input: z.input<typeof EnvLookupInput>): {
      id: string;
      names: string[];
      projects: {
        projectId: string;
        name: string;
        looked: string[];
        found: { name: string; path: string; empty: boolean }[];
      }[];
    } {
      const data = EnvLookupInput.parse(input);
      const r = must(data.id);
      const config = configOf(r);
      const own = secretsOf(r.id, config)
        .map((x) => x.name)
        .filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) && n.toLowerCase() !== 'authorization');
      const guess = noKeyNameIn(r.error);
      const names = data.names ?? [...new Set([...own, ...(guess ? [guess] : [])])];
      // The service's keys too: a remote server's Authorization header takes RESEND_API_KEY.
      const service = serviceOf(r.displayName)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
      const isKey = (n: string) =>
        names.includes(n) ||
        (!data.names &&
          service.length >= 3 &&
          n.replace(/_/g, '').startsWith(service) &&
          /(KEY|TOKEN|SECRET)$/.test(n));
      return {
        id: r.id,
        names,
        projects: lookupProjects(r, data.projectId).map((p) => {
          const { looked, found } = searchEnv(p.repoPath, isKey, p.appPath);
          return { projectId: p.id, name: p.name, looked, found };
        }),
      };
    },

    /**
     * Copies one variable from a project's env file into the Keychain for this server, after you
     * confirmed "Use <variable> from <path>" (ADR 0042). The file is read once, now, and
     * never again: changing the file later changes nothing until you do this again. The value is
     * never returned or logged.
     */
    async useEnvSecret(input: z.input<typeof UseEnvSecretInput>): Promise<McpServerView> {
      const data = UseEnvSecretInput.parse(input);
      const r = must(data.id);
      const p = projectRef(data.projectId);
      const variable = data.variable ?? data.name;
      const value = readEnvValue(p.repoPath, data.path, variable);
      if (!value)
        throw new StruktError(
          'NOT_FOUND',
          `${variable} isn't set in ${data.path} any more. Set it there, or paste the key instead.`,
        );
      const known = secretsOf(r.id, configOf(r)).some((s) => s.name === data.name);
      const view = known
        ? await host.setSecret({ id: r.id, name: data.name, value })
        : await host.addSecret({ id: r.id, name: data.name, value });
      database.events.append({
        type: 'mcp.secret_from_env',
        subjectType: 'mcp_server',
        subjectId: r.id,
        data: { name: data.name, variable, path: data.path },
      });
      return view;
    },

    /**
     * Every project's recommendations, the dismissed ones too (marked `hidden`), for the MCP
     * tab's Suggested list. A project that can't be read is left out.
     */
    suggestions(): Recommendation[] {
      return projectsList().flatMap((p) => {
        try {
          return host.projectRecommendations({ projectId: p.id, includeHidden: true });
        } catch {
          return [];
        }
      });
    },

    /**
     * Hides a recommendation, or shows it again with `dismissed: false`. Showing a project's
     * again also lifts a dismissal for its whole repo, so it really comes back.
     */
    dismiss(input: z.input<typeof DismissInput>): void {
      const { key, dismissed = true } = DismissInput.parse(input);
      if (dismissed) {
        db.insert(mcpDismissed).values({ key }).onConflictDoNothing().run();
        return;
      }
      db.delete(mcpDismissed).where(eq(mcpDismissed.key, key)).run();
      const m = /^project:([^:]+):(.+)$/.exec(key);
      const p = m ? projectsList().find((x) => x.id === m[1]) : undefined;
      if (p && m)
        db.delete(mcpDismissed)
          .where(eq(mcpDismissed.key, `${p.repoPath}:${m[2]}`))
          .run();
    },

    /** Registers mapped servers as providers (the daemon calls it once at start). */
    syncProviders,

    /** Closes every open connection (the daemon stops). */
    async close(): Promise<void> {
      await Promise.all([...live.keys()].map(drop));
    },
  };
  return host;
}
export type McpHost = ReturnType<typeof createMcpHost>;
export type { ServerConfigInput };
