import {
  connectDaemon,
  listProcedures,
  removeRuntimeInfo,
  routerCall,
  startApiServer,
  type ApiContext,
  writeRuntimeInfo,
  type ApiServer,
  type DaemonControl,
  type RuntimeInfo,
} from '@strukt/api';
import {
  createCore,
  REVIEW_POLL_MS,
  trackedSmall,
  WORK_POLL_MS,
  type Core,
  type DashboardSpecSource,
  type DashboardsService,
  type Probe,
  type VerifyPort,
} from '@strukt/core';
import { createSampleStore, nativeProcessSource } from '@strukt/governor';
import { createHome, type HomeService } from '@strukt/home';
import {
  envSecrets,
  firstOf,
  memorySecretStore,
  setHttpCallRecorder,
  setNetworkWatch,
  type ProviderRegistry,
  type SecretStore,
  type ToolPermit,
} from '@strukt/providers';
import { and, eq, openDatabase, settings as settingsTable, type Database } from '@strukt/db';
import {
  callSignal,
  createInterrupts,
  NetGuardError,
  newToken,
  parseRequestRules,
  secretStoreFor,
  type SecretStoreInfo,
} from '@strukt/shared';
import { acpHooks } from './acp';
import { DAEMON_BUILD, DAEMON_VERSION } from './build';
import { fakeApiFromEnv } from './fakeApi';
import {
  createRehSupervisor,
  type LookupExtension,
  type RehSupervisor,
  type VsCodePaths,
} from '@strukt/editor';
import { connect } from 'node:net';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { boot, type BootContext, type BootOptions } from './boot';
import { createEditorControl } from './editor';
import { createRunManager } from './run';
import { createListening } from './listening';
import { createPtyManager, loadNodePty, terminalControl, type SpawnPty } from './pty';
import { serverHasTerminals, stopTerminalsOf } from './terminals';
import { createEngine, type Engine, type EngineStep } from './engine/loop';
import { createHousekeeping, type Housekeeping, type HousekeepingJob } from './engine/housekeeping';
import { startDashboards } from './dashboards';
import { acquireLock } from './lock';
import { keychainSecrets, type SecurityTool } from './keychain';
import { withAddress } from './connectivity';
import { copyForPreview, isPreview, lockAgents } from './preview';
import {
  createProviders,
  demoRemotesIn,
  experimentalProviders,
  isDemo,
  SECRET_ENV,
  syncClaudeAccounts,
} from './providers';
import { createPriceTable, isGeneratorId } from '@strukt/provider-openai-compatible';
import { CODEX_ID } from '@strukt/provider-codex';
import { homeVitals } from './vitals';
import { calendarHostOf, calendarProviderFor, processVitals } from '@strukt/api';
import { createGitHubMentions, ghCliToken } from '@strukt/provider-github';
import { githubHostOf as githubHostOfApi } from '@strukt/shared';
import { startToday, type TodayEngine } from './today';
import { demoCalendarFromEnv, fakeCalendarFromEnv } from './fakeCalendar';
import { shortcuts as macShortcuts } from './shortcuts';
import { startDiagnostics, type Recorder } from './diagnostics';
import { startSleepWatch } from './sleep';
import {
  appBinary,
  createMacNotifications,
  MAC_NOTIFICATIONS_MANIFEST,
  runDetached,
  type NotifyRunner,
} from './notifications';
import { agentSessionSetup, checksSandbox } from './sandbox';
import { loginShellVars } from './shellEnv';
import { githubTool } from './githubTool';
import { runAppTool } from './runTool';
import { createEditorContexts, editorContextTool } from './editorContext';
import { AUTH_VARS } from '@strukt/provider-claude';
import {
  apiSourceInstructions,
  apiSourceTools,
  catalogFor,
  codeModeInstructions,
  codeModeTool,
  createCodeRunStats,
  createFaviconResolver,
  createMcpHost,
  fileLookupCache,
  type ApiDeps,
  type McpConnector,
  type McpHost,
} from '@strukt/provider-mcp';
import {
  CLAUDE_SKILLS_AGENT,
  createSkills,
  pinnedRunner,
  hiddenSuggestionsByProject,
  type SkillsRunner,
  type SkillsService,
} from '@strukt/skills';
import { basename } from 'node:path';
import { initBash } from '@strukt/policy';
import { spaceSetup } from './spaces';
import { createLocalCi } from '@strukt/verify';
import { verifyPort } from './verify';
import { governorSteps, startGovernor, type LiveGovernor } from './governor';
import type { GovernorControl } from '@strukt/api';
import type { GovernorDeps } from '@strukt/governor';

export { DAEMON_VERSION } from './build';

/** API sources in demo mode: refused before any name is looked up or request is sent. */
const DEMO_API: ApiDeps = {
  resolve: () => Promise.reject(new NetGuardError('Demo mode calls no real API.')),
  send: () => Promise.reject(new NetGuardError('Demo mode calls no real API.')),
};

export type StopReason = 'asked' | 'idle' | 'signal' | 'error';

export interface DaemonOptions extends BootOptions {
  /** The editor server supervisor. Defaults to the pinned VSCodium REH under `<home>/editor`. */
  editor?: RehSupervisor;
  /** Install the editor server right after start, so the first editor opens fast. Off by default. */
  prepareEditor?: boolean;
  /** Where VS Code keeps your setup, for the import (tests). Defaults to VS Code's own folders. */
  vscode?: VsCodePaths;
  /** Checks an extension on Open VSX (tests). */
  lookupExtension?: LookupExtension;
  /**
   * Dev preview mode (D17.5): run with a copy of your data without starting work or agents.
   * Default: from STRUKT_PREVIEW=1.
   */
  preview?: boolean;
  /** Keep project settings in each repo's `.strukt/` (ADR 0012). On by default. */
  projectConfigInRepo?: boolean;
  /** Install the default editor theme from Open VSX on the first editor start. On by default. */
  editorDefaultLook?: boolean;
  /** Housekeeping jobs to schedule. Later deliveries register theirs here. */
  housekeepingJobs?: readonly HousekeepingJob[];
  /** Engine steps to run between the stop check and housekeeping (tests). */
  extraSteps?: readonly EngineStep[];
  /** AI providers. Default: Claude, or the fake with STRUKT_FAKE_AGENT=1 or STRUKT_DEMO=1. */
  providers?: ProviderRegistry;
  /** Run agent sessions under the OS sandbox. Default: on where macOS provides it. */
  agentSandbox?: boolean;
  /**
   * Where provider keys are saved. Default: the macOS Keychain under this data folder's own
   * service, or memory with `STRUKT_SECRETS=memory` (`secretStoreFor`).
   */
  secrets?: SecretStore;
  /** The `security` tool the Keychain store runs. Default: macOS's own. Tests pass a fake. */
  securityTool?: SecurityTool;
  /**
   * The memory governor. Default: on macOS, reading this Mac. Tests and the simulator pass fakes
   * for its readings, processes and signals; false turns it off.
   */
  governor?: false | Partial<GovernorDeps>;
  /** Starts a terminal's program (node-pty by default on macOS); tests pass a fake. */
  spawnPty?: SpawnPty;
  /** How MCP servers are reached. Default: runs the program or calls the URL. Tests pass memory. */
  mcpConnector?: McpConnector;
  /** How API sources resolve names and send requests. Default: the system's, through the guard. */
  mcpApi?: ApiDeps;
  /** Runs the Skills CLI. Default: npx. Tests pass a fake. */
  skillsRunner?: SkillsRunner;
  /**
   * Posts macOS notifications while no app is connected (ADR 0018). Default: started detached;
   * off under Vitest, where tests pass a fake runner to turn it on.
   */
  notifyRunner?: NotifyRunner;
  /** Your home folder, for global skills. Default: the user's. */
  userHome?: string;
  /** The checks browser (D14). Default: Strukt's headless Chromium. Tests pass a fake. */
  verify?: VerifyPort;
  /**
   * The secure request that tells whether this Mac is online (D16.1). Default: none, so tests
   * never reach the network; the daemon process passes the real one.
   */
  connectivityProbe?: Probe;
  /** Watch the wall clock for sleeps (default true; tests that move the clock turn it off). */
  sleepWatch?: boolean;
  /** Where dashboard specs come from. Default: each repo's `.strukt/dashboards/` and `<data>/dashboards/`. */
  dashboardSpecs?: DashboardSpecSource;
}

export interface RunningDaemon {
  readonly status: 'running';
  readonly info: RuntimeInfo;
  readonly core: Core;
  readonly boot: BootContext;
  readonly server: ApiServer;
  readonly engine: Engine;
  readonly housekeeping: Housekeeping;
  readonly editor: RehSupervisor;
  /** The memory governor, when it runs. */
  readonly governor: LiveGovernor | null;
  /** Home's chat, cards and memory. */
  readonly home: HomeService;
  /** MCP servers you added. */
  readonly mcp: McpHost;
  /** Dashboards: specs, cached results and the refresh scheduler. */
  readonly dashboards: DashboardsService;
  /** Skills through the Skills CLI. */
  readonly skills: SkillsService;
  /** Local diagnostics (ADR 0033), off unless `diagnostics.record` is on. */
  readonly diagnostics: Recorder;
  /** Spaces paused because the previous run did not stop cleanly. */
  readonly recovered: string[];
  /** Resolves with the reason once the daemon has fully stopped. */
  readonly stopped: Promise<StopReason>;
  stop(reason: StopReason): Promise<void>;
}

export interface AlreadyRunning {
  readonly status: 'already-running';
  readonly pid: number;
}

/** How often open PRs are read from their code host. */
export const PR_POLL_MS = 3 * 60_000;
/** In low-bandwidth mode (D16.2). */
export const PR_POLL_LOW_BANDWIDTH_MS = 20 * 60_000;
/** Held messages and usage limits are looked at this often (D16). */
export const DELIVER_HELD_MS = 5000;

/** Config spaces are looked at this often, besides their watchers (ADR 0044). */
export const CONFIG_SPACE_SYNC_MS = 5000;

/** Housekeeping every daemon runs. Tests pass their own list. */
export function defaultHousekeepingJobs(core: Core): HousekeepingJob[] {
  return [
    {
      // Long-lived branches that were merged or deleted: ask once, remove or keep.
      name: 'environment branches',
      intervalMs: 30 * 60_000,
      network: true,
      lowBandwidth: 'off',
      run: async () => {
        await core.environments.checkBranches();
      },
    },
    {
      // Tool, MCP and API calls older than a month; turns and model calls stay for usage.
      name: 'old calls',
      intervalMs: 6 * 60 * 60_000,
      run: () => {
        core.calls.prune();
        core.time.prune();
      },
    },
    {
      // Disk sizes for Activity, measured in the background.
      name: 'disk',
      intervalMs: 30 * 60_000,
      run: async () => {
        await core.disk.measure();
      },
    },
    {
      // Items assigned to you in every connected tracker. Your Refresh runs it at once.
      name: 'tracker items',
      intervalMs: WORK_POLL_MS,
      // Trackers are off in low-bandwidth mode; your Refresh still runs.
      network: true,
      lowBandwidth: 'off',
      run: async () => {
        if (core.settings.get()['features.work']) await core.work.sync();
      },
    },
    {
      // Reference repos: fast-forward the shared clones, copy into spaces, raise held changes.
      name: 'reference repos',
      intervalMs: 4 * 60_000,
      // Fetches need the network: none offline or in low-bandwidth mode (D16).
      network: true,
      lowBandwidth: 'off',
      run: async () => {
        await core.referenceSync.syncAll();
      },
    },
    {
      // PRs waiting for your review on each code host (D11.1); checkouts of PRs that closed
      // or left the list are removed on the way.
      name: 'reviews waiting',
      intervalMs: REVIEW_POLL_MS,
      // Code hosts are read every 15 minutes in low-bandwidth mode, never offline (D16).
      network: true,
      lowBandwidth: PR_POLL_LOW_BANDWIDTH_MS,
      run: async () => {
        const s = core.settings.get();
        if (s['features.reviews'] && s['review.sync']) await core.codeReview.sync();
      },
    },
    {
      // One pre-review at a time, only when it is on and memory has room (D11.3).
      name: 'pre-reviews',
      // AI calls: none offline or in low-bandwidth mode.
      network: true,
      lowBandwidth: 'off',
      intervalMs: 60_000,
      run: async () => {
        await core.codeReview.preReviewNext();
      },
    },
    {
      // Scheduled and triggered briefs (D34.3): due ones add themselves to the queue. Event
      // triggers read the events the PR and tracker jobs record. Off with Work and queue.
      name: 'brief triggers',
      intervalMs: 60_000,
      run: () => {
        core.triggers.tick();
      },
    },
    {
      // Open PRs: checks, reviews, comments, conflicts, behind (D10.5). What you hear about
      // follows the "After the PR is open" setting.
      name: 'pull requests',
      intervalMs: PR_POLL_MS,
      network: true,
      lowBandwidth: PR_POLL_LOW_BANDWIDTH_MS,
      run: async () => {
        await core.prs.watchAll();
      },
    },
  ];
}

/** Event types the Memory timeline and the Events list in Activity show. */
const ACTIVITY_EVENTS = [
  'space.created',
  'space.ready',
  'space.status_changed',
  'space.priority_changed',
  'space.autonomy_changed',
  'queue.item_started',
  'queue.item_failed',
  'daemon.started',
  'daemon.stopped',
];

/**
 * Opens a sign-in page in your browser (OAuth). Only https pages, handed to macOS's `open` as
 * one argument, never through a shell.
 */
/**
 * Hidden skill suggestions used to be one list of words for every project. Each word stays
 * hidden in every project you have, kept per project from now on (decision 21). True once
 * nothing is left to move.
 */
export function migrateHiddenSuggestions(db: Database, core: Core): boolean {
  const where = and(
    eq(settingsTable.scope, 'global'),
    eq(settingsTable.scopeId, ''),
    eq(settingsTable.key, 'skills.hiddenSuggestions'),
  );
  const row = db.db.select().from(settingsTable).where(where).get();
  const moved = hiddenSuggestionsByProject(
    row?.value,
    core.projects.list().map((p) => p.id),
  );
  if (!moved) return true;
  core.settings.set({ key: 'skills.hiddenSuggestions', value: moved });
  return true;
}

export function openInBrowser(url: string): Promise<void> {
  if (!/^https:\/\/[^\s]+$/.test(url))
    return Promise.reject(new Error('Only https pages open in the browser.'));
  return new Promise((resolve, reject) =>
    execFile('/usr/bin/open', [url], { timeout: 10_000 }, (error) => (error ? reject(error) : resolve())),
  );
}

/** The governor as the API sees it. */
function governorControl(gov: LiveGovernor['governor'], core: Core): GovernorControl {
  const store = createSampleStore(core.database);
  const recent = core.database.sqlite.prepare<[number, ...string[]], Record<string, unknown>>(
    `select seq, at, type, subject_id as subjectId, data from events
      where at >= ? and (type like 'governor.%' or type in (${ACTIVITY_EVENTS.map(() => '?').join(', ')}))
      order by seq desc limit 300`,
  );
  return {
    status: () => gov.status(Date.now()),
    usage: () => gov.usage(),
    timeline: (windowMs) => {
      const now = Date.now();
      return {
        points: store.timeline(now, windowMs),
        events: recent
          .all(now - windowMs, ...ACTIVITY_EVENTS)
          .map((r) => ({
            seq: Number(r.seq),
            at: Number(r.at),
            type: String(r.type),
            subjectId: (r.subjectId as string | null) ?? null,
            data: JSON.parse(String(r.data)) as Record<string, unknown>,
          }))
          .filter((e) => e.type !== 'governor.level_changed' || e.data.to !== e.data.from),
      };
    },
    manualStart: (spaceId) => gov.manualStart(Date.now(), spaceId),
  };
}

/** Resolves true when something accepts connections on the socket. */
function socketAnswers(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/**
 * Starts the daemon in this process: one instance per data folder, recovering from a crash
 * of the previous run, serving the API and stopping itself when idle.
 */
export async function runDaemon(options: DaemonOptions = {}): Promise<RunningDaemon | AlreadyRunning> {
  const ctx = boot(options);
  const { paths, config, log } = ctx;
  const preview = options.preview ?? isPreview();

  const existing = await connectDaemon(paths, 1000);
  if (existing) {
    await existing.client.close();
    return { status: 'already-running', pid: existing.info.pid };
  }
  const lock = await acquireLock(paths.lock, () => socketAnswers(paths.socket));
  if (!lock.ok) return { status: 'already-running', pid: lock.holder };
  const releaseLock = lock.release;

  let database: Database | undefined;
  try {
    // The guard's bash parser (WebAssembly) loads once, before any session starts.
    await initBash();
    database = openDatabase({ file: paths.db });
    const db = database;
    // The Keychain under this data folder's own service, or memory: never another folder's items
    // (F-SEC-2). `strukt status` names the store.
    const secretStore: SecretStoreInfo = options.secrets
      ? { kind: 'memory', reason: 'caller' }
      : secretStoreFor(paths.home);
    const secrets =
      options.secrets ??
      (secretStore.kind === 'keychain'
        ? keychainSecrets(options.securityTool, secretStore.service)
        : memorySecretStore());
    log.info({ secretStore }, 'secret store');
    // Demo mode: only the demo's providers, and nothing that reaches a real account or your own
    // setup (other apps' MCP servers, your slash commands and skills, real APIs).
    const demo = isDemo(process.env);
    // Your choice of how to reach Claude, read from settings once they exist.
    let claudeMode: () => 'api_key' | 'claude_cli' = () => 'api_key';
    let autoModel: () => boolean = () => false;
    const registry =
      options.providers ??
      createProviders({
        secrets: firstOf(secrets, envSecrets(process.env, SECRET_ENV)),
        store: secrets,
        claudeMode: () => claudeMode(),
        autoModel: () => autoModel(),
        ...(demo ? { demoRemotes: demoRemotesIn(paths.home) } : {}),
      });
    // Dev preview, lock 2: no agent or small model ever starts.
    if (preview) lockAgents(registry);
    // API sources: the network, or the soak's fake API on the fake agent (STRUKT_FAKE_API=1).
    // In demo mode every API source call stops before it leaves the Mac.
    const mcpApi = options.mcpApi ?? (demo ? DEMO_API : fakeApiFromEnv(process.env, paths.home));
    // Sleep and dropped connections stop MCP calls in flight; back online, they try once more.
    const interrupts = createInterrupts();
    // The same token the GitHub provider uses: the Keychain's, else the GitHub CLI's.
    const githubMentions = createGitHubMentions({
      secrets: firstOf(secrets, ghCliToken({ host: githubHostOfApi(process.env.STRUKT_GITHUB_API_URL) })),
    });
    // Linear mentions and assignments, through the Linear tracker's own sign-in. Not signed in to
    // Linear means nothing to list, not a failed sync.
    const linearMentions = {
      id: 'linear',
      displayName: 'Linear',
      async list(since: number) {
        const linear = registry.find('tracker', 'linear');
        if (!linear?.mentions) return [];
        try {
          return (await linear.mentions(since)).map((m) => ({ ...m, kind: 'mention' as const }));
        } catch (error) {
          if ((error as { code?: unknown }).code === 'UNAUTHORIZED') return [];
          throw error;
        }
      },
    };
    const mcp = createMcpHost(db, {
      secrets,
      interrupts,
      registry,
      // Mapping tracker servers and looking up official servers: Strukt's own work in usage.
      smallModel: () =>
        trackedSmall(registry.find('small_model'), core.calls, {
          name: 'MCP servers',
          purpose: 'strukt',
        }),
      // Official servers found on services' websites, kept per service (ADR 0040).
      lookupCache: fileLookupCache(join(paths.home, 'mcp-official.json')),
      // A tracker just mapped: fetch its items now, not on the next timer.
      onMapped: (providerId) => {
        if (!core.settings.get()['features.work']) return;
        void core.work.sync({ provider: providerId }, true).catch((err: unknown) => {
          log.warn({ err, providerId }, 'could not fetch a mapped tracker');
        });
      },
      ...(options.mcpConnector ? { connector: options.mcpConnector } : {}),
      ...(mcpApi ? { api: mcpApi } : {}),
      // A demo never offers the servers you set up in other apps.
      ...(demo ? { importFiles: [] } : {}),
      // Which servers reach which project: read when asked, so new projects count at once.
      projects: () =>
        core.projects
          .list()
          .map((p) => ({ id: p.id, name: p.name, repoPath: p.repoPath, appPath: p.appPath })),
      openUrl: openInBrowser,
      // Servers without a built-in logo show their website's favicon: cached, never fetched
      // offline, in low-bandwidth mode or in a demo.
      ...(demo
        ? {}
        : {
            icons: createFaviconResolver({
              dir: join(paths.home, 'icons'),
              network: () => ({ offline: core.travel.offline(), lowBandwidth: core.travel.lowBandwidth() }),
            }),
          }),
    });
    let hiddenMoved = false;
    // Repos you added, for skill scopes. Read when asked, so new projects count at once.
    const skills = createSkills({
      // The pinned CLI from Strukt's own folder, never one a repo's node_modules or .npmrc picks.
      run: options.skillsRunner ?? pinnedRunner({ dir: join(paths.home, 'tools', 'skills') }),
      // A demo's global skills are its own (none), not yours.
      ...(options.userHome || demo ? { home: options.userHome ?? paths.home } : {}),
      repos: () =>
        core.projects.list().map((p) => ({ id: p.id, name: basename(p.repoPath), root: p.repoPath })),
      onEvent: (type, data) => db.events.append({ type, data }),
      suggestionPrefs: () => {
        if (!hiddenMoved) hiddenMoved = migrateHiddenSuggestions(db, core);
        const s = core.settings.get();
        return { on: s['skills.suggest'], hidden: s['skills.hiddenSuggestions'] };
      },
      setHidden: (hidden) => core.settings.set({ key: 'skills.hiddenSuggestions', value: hidden }),
      // The agents in use and where each reads skills (D23.5): installs go to every one.
      // An agent without skills gets none; one that names no target takes them as Claude does.
      agents: () =>
        registry
          .list('agent')
          .filter((m) => registry.find('agent', m.id)?.capabilities.skills)
          .map((m) => ({ id: m.id, name: m.displayName, target: m.skills ?? CLAUDE_SKILLS_AGENT.target })),
    });
    const repoRootOf = (projectId: string) =>
      core.projects.list().find((p) => p.id === projectId)?.repoPath ?? null;
    // Package-manager caches for sandboxed agents and checks: outside the data folder (which
    // they can't reach) and apart from your own caches (docs/security/tool-caches.md).
    const toolCaches =
      paths.home === join(homedir(), 'Library', 'Application Support', 'strukt')
        ? join(homedir(), 'Library', 'Caches', 'strukt', 'tool-caches')
        : `${paths.home}-tool-caches`;
    const sandboxSetup =
      options.agentSandbox === false
        ? undefined
        : agentSessionSetup({
            struktHome: paths.home,
            toolCaches,
            shellEnv: loginShellVars,
            claudeMode: () => claudeMode(),
            claudeAccountsDir: paths.claudeAccounts,
            claudeSpacesDir: join(paths.home, 'agents', 'claude-spaces'),
            referenceCopies: (spaceId) => core.referenceSync.copiesFor(core.spaces.get(spaceId)),
            // Read at each call, so Always allow counts from the next command.
            alwaysAllow: (spaceId) =>
              core.alwaysAllow.list({ projectId: core.spaces.get(spaceId).projectId }),
            // The space's approval level (ADR 0058), read at each call.
            autonomy: (spaceId) => core.spaces.get(spaceId).autonomy,
            // Read when a session starts, so a changed list counts from the next one.
            realData: (spaceId) => {
              try {
                return parseRequestRules(core.settings.get({ spaceId })['verify.realDataRequests']);
              } catch {
                return [];
              }
            },
          });
    const checksWrap =
      options.agentSandbox === false
        ? undefined
        : checksSandbox({
            struktHome: paths.home,
            toolCaches,
            shellEnv: loginShellVars,
            referenceCopies: (spaceId) => core.referenceSync.copiesFor(core.spaces.get(spaceId)),
          });
    // Pre-reviews wait for memory to be fine; the governor starts below.
    let memoryFine: () => boolean = () => true;
    // What an agent is told about its servers and API sources (ADR 0028).
    const agentMcpInstructions = (projectId?: string) =>
      [mcp.agentInstructions(projectId), apiSourceInstructions(mcp.agentApiSources(projectId))]
        .filter(Boolean)
        .join('\n\n');
    // Code mode (ADR 0061): MCP tools reached through code in a sandbox, by the ai.codeMode
    // setting. Its runs are counted for diagnostics and logged under part "code".
    const codeRuns = createCodeRunStats();
    const codeLog = log.child({ part: 'code' });
    const codeModeFor = (scope: 'chat' | 'space', projectId?: string): boolean => {
      const mode = core.settings.get()['ai.codeMode'];
      if (mode === 'off' || (mode === 'chats' && scope === 'space')) return false;
      return Object.keys(mcp.agentServers(projectId)).length > 0;
    };
    const codeInstructionsFor = (projectId?: string) =>
      [
        codeModeInstructions(catalogFor(mcp, projectId)),
        apiSourceInstructions(mcp.agentApiSources(projectId)),
      ]
        .filter(Boolean)
        .join('\n\n');
    // The price table (D24.4): read only while a text generator is on, never offline or in
    // low-bandwidth mode, and kept in the data folder between runs.
    const priceTable = createPriceTable({
      file: join(paths.home, 'cache', 'prices.json'),
      network: () => ({ offline: core.travel.offline(), lowBandwidth: core.travel.lowBandwidth() }),
      calls: { start: (call) => core.calls.start(call) },
    });
    // Each space's run command (the editor's Run tab); stopped with the daemon. Made before the
    // core, since a space's agent reads and starts it through run_app.
    const run = createRunManager({ log: log.child({ part: 'run' }) });
    // A space's terminals (ADR 0064): shells the engine runs for you, drawn in the window's dock.
    const ptys =
      process.platform === 'darwin' || options.spawnPty
        ? createPtyManager({
            log: log.child({ part: 'terminals' }),
            spawn: options.spawnPty ?? loadNodePty(),
            shell: () => loginShellVars()?.SHELL || process.env.SHELL || '/bin/zsh',
          })
        : null;
    // What each space's editor shows, for its agent's editor_context tool. Memory only.
    const editorContexts = createEditorContexts();
    const core = createCore(db, {
      interrupts,
      // Each project's own settings and workflows live in its repo's .strukt/ (ADR 0012).
      projectConfigInRepo: options.projectConfigInRepo ?? true,
      // Experimental integrations (ADR 0034): registered only while their switches are on.
      experimental: demo
        ? []
        : experimentalProviders({
            secrets,
            registry,
            generatorConfig: (id) => core.settings.get()['ai.generators'][id] ?? {},
            gitlabUrl: () => core.settings.get()['gitlab.url'],
            price: (model, provider) => priceTable.lookup(model, provider),
            clientVersion: DAEMON_VERSION,
          }),
      // Local ACP commands you add (D26.6): checked, run and signed in by the engine.
      ...(demo ? {} : { acp: acpHooks({ secrets, struktHome: paths.home, clientVersion: DAEMON_VERSION }) }),
      // Prices for models other than Claude (D24.4), estimates from a public price list.
      priceTable: { lookup: (model) => priceTable.lookup(model), info: () => priceTable.info() },
      // Today (ADR 0078): calendars through provider-calendar, Shortcuts through execFile.
      today: {
        // The soak's calendar on the fake agent (STRUKT_FAKE_CALENDAR=1), the demo's in demo mode, else the real reader.
        calendarProvider:
          fakeCalendarFromEnv(process.env, paths.home) ??
          demoCalendarFromEnv(process.env) ??
          calendarProviderFor,
        hostOf: calendarHostOf,
        shortcuts: macShortcuts,
        // The people inbox (D36.18): messaging MCP servers you mapped, and GitHub mentions.
        messageSources: () => [...mcp.messageSources(), githubMentions, linearMentions],
      },
      // A space's agent calls its project's API sources through Strukt: the key stays here.
      // Anything but a GET asks first with an approval card in the space's Needs you.
      spaceTools: (space, approve) => [
        // Read-only gh as you: gh has no sign-in in the sandbox (ADR 0056).
        githubTool(() => core.spaces.get(space.id).worktreePath ?? null),
        // What you have open, selected and the editor's problems.
        editorContextTool(editorContexts, space.id),
        // The run command shared with your Run tab: starting asks first, it runs as you.
        runAppTool(
          {
            run,
            approve,
            input: () => {
              const s = core.spaces.get(space.id);
              const command = core.projects.get(s.projectId).commands.run?.trim();
              if (!s.worktreePath) return { error: 'This space has no folder yet, so nothing can run.' };
              if (!command)
                return {
                  error:
                    "This project has no run command. Ask the user to add one in the project's settings, or run the server in the shell in the background.",
                };
              return { command, cwd: s.worktreePath, port: s.portStart ?? null };
            },
          },
          space.id,
        ),
        ...apiSourceTools(mcp, space.projectId, {
          ask: async ({ source, line }) =>
            (
              await approve({
                title: `Call ${source.name}?`,
                body: `The agent wants to send ${source.method} to ${source.name}, which can change things there. Strukt adds the sign-in itself.`,
                detail: line,
              })
            ).allow
              ? 'allow'
              : 'deny',
        }),
      ],
      codeReview: { checkoutRoot: join(paths.home, 'reviews'), canPreReview: () => memoryFine() },
      disk: {
        own: () => [
          { label: 'Database', path: paths.db },
          { label: 'Logs', path: paths.logs },
          { label: 'Editor server', path: join(paths.home, 'editor') },
          { label: 'PR checkouts', path: join(paths.home, 'reviews') },
        ],
      },
      providers: registry,
      secrets,
      // Other Claude accounts (D22.3): their providers join the registry once connected.
      claudeAccounts: {
        dir: paths.claudeAccounts,
        sync: (accounts) => {
          syncClaudeAccounts(registry, accounts, {
            secrets,
            folder: (id) => core.claudeAccounts!.folder(id),
          });
          // Dev preview: the accounts' agents never start either.
          if (preview) lockAgents(registry);
        },
      },
      log,
      // Work says when a tracker server waits for a mapping or a sign-in.
      trackerServers: () =>
        mcp
          .list()
          .filter((s) => s.category === 'tracker' && s.enabled)
          .map((s) => ({
            id: s.id,
            name: s.displayName,
            needsMapping: s.needsMapping,
            signedOut: s.status === 'needs_auth',
          })),
      // Setup on a branch an agent may have committed to runs like the checks (D19.4).
      spaces: spaceSetup(paths.home, log.child({ part: 'spaces' }), {
        ...(checksWrap
          ? {
              wrap: (cwd: string, argv: readonly string[]) =>
                checksWrap({ cwd, sha: '', commands: [] }, argv),
            }
          : {}),
        dropEnv: [...new Set([...AUTH_VARS, ...Object.values(SECRET_ENV)])],
      }),
      // The checks run the agent's code: under its sandbox, without credentials (D19.4).
      checksRunner: createLocalCi({
        dropEnv: [...new Set([...AUTH_VARS, ...Object.values(SECRET_ENV)])],
        ...(checksWrap ? { wrap: checksWrap } : {}),
      }),
      verify: options.verify ?? verifyPort(paths.home),
      dataDir: paths.home,
      openUrl: openInBrowser,
      // Your slash commands: Strukt's folder, then your agent's own (D5.7).
      commandDirs: demo
        ? [join(paths.home, 'commands')]
        : [join(paths.home, 'commands'), join(homedir(), '.claude', 'commands')],
      // Demo mode: setup runs no gh or claude, checks no key and connects no account.
      demo,
      ...(options.connectivityProbe
        ? {
            // Your own address from Settings › Travel, when you set one.
            connectivityProbe: withAddress(
              options.connectivityProbe,
              () => core.settings.get()['travel.probeUrl'],
            ),
          }
        : {}),
      ai: {
        registry,
        runtime: {
          onError: (err, context) => log.warn({ err, context }, 'ai runtime problem'),
          // The sandbox and guard, plus the MCP servers you added (work sessions only).
          sessionSetup: (space, purpose, agent) => ({
            ...sandboxSetup?.(space, purpose, agent),
            ...(purpose === 'work'
              ? {
                  mcpServers: mcp.agentServers(space.projectId),
                  mcpInstructions: agentMcpInstructions(space.projectId),
                  ...(codeModeFor('space', space.projectId)
                    ? {
                        codeInstructions: codeInstructionsFor(space.projectId),
                        codeTools: ({
                          requirement,
                          signal,
                        }: {
                          requirement?: ToolPermit;
                          signal: AbortSignal;
                        }) => [
                          codeModeTool({
                            host: mcp,
                            projectId: space.projectId,
                            ...(requirement ? { requirement } : {}),
                            calls: core.calls,
                            purpose: 'space',
                            spaceId: space.id,
                            stats: codeRuns,
                            log: codeLog,
                            signal: () => {
                              const turn = callSignal();
                              return turn ? AbortSignal.any([turn, signal]) : signal;
                            },
                          }),
                        ],
                      }
                    : {}),
                  // Skills where the session's agent takes them (D23.5): Claude's by default.
                  ...(space.worktreePath
                    ? {
                        skills: skills.forSession(
                          repoRootOf(space.projectId),
                          space.worktreePath,
                          agent?.skills,
                        ),
                      }
                    : {}),
                }
              : {}),
          }),
        },
      },
    });
    // The Claude accounts you added and connected join the registry (D22.3).
    void core.claudeAccounts
      ?.sync()
      .catch((err: unknown) => log.warn({ err }, 'could not register the Claude accounts'));
    claudeMode = () => {
      try {
        return core.settings.get()['ai.claudeAuth'];
      } catch {
        return 'api_key';
      }
    };
    autoModel = () => {
      try {
        return core.settings.get()['ai.autoModel'];
      } catch {
        return false;
      }
    };
    // macOS notifications while the app is closed; the app shows them itself while connected.
    // A test run never posts real ones: tests pass a fake runner to turn it on.
    const notifyRun = options.notifyRunner ?? (process.env.VITEST ? undefined : runDetached);
    if (notifyRun && !registry.find('notifications', MAC_NOTIFICATIONS_MANIFEST.id))
      registry.register(
        MAC_NOTIFICATIONS_MANIFEST,
        createMacNotifications({
          appConnected: () => core.notificationClients.count() > 0,
          app: appBinary(),
          run: notifyRun,
        }),
      );
    // Tracker and code host calls show in Activity's Live flow.
    setHttpCallRecorder(core.calls);
    // A text generator or Codex just turned on: read the price table now, not at the next hour.
    // Codex reports tokens but no cost, so its cost comes from the same list (D25.8).
    const generatorOn = () =>
      registry.list('small_model').some((m) => isGeneratorId(m.id) && m.stability === 'experimental') ||
      Boolean(registry.manifest('agent', CODEX_ID));
    core.settings.onChange((key) => {
      if ((key === 'experimental.providers' || key === 'ai.smallCalls') && generatorOn())
        void priceTable.refresh();
    });
    // Offline, provider calls don't leave the Mac; how they go tells connectivity early (D16.1).
    const connectivity = core.travel.connectivity;
    setNetworkWatch({
      offline: () => connectivity.offline(),
      report: (o) => connectivity.report(o),
      interrupted: () => interrupts.signal(),
    });

    // MCP servers mapped as trackers join the registry, so Work syncs their items.
    mcp.syncProviders();
    // Tracker servers that connected before Strukt mapped them by itself get mapped now.
    void mcp.autoMapAll().catch((err: unknown) => log.warn({ err }, 'could not map tracker servers'));

    // Older spaces kept a base that can't take a PR (their own branch, or origin/...): fix it.
    try {
      const fixed = core.fixSpaceBases();
      if (fixed.length) log.info({ spaces: fixed.length }, 'space bases fixed');
    } catch (err) {
      log.warn({ err }, 'could not fix space bases');
    }

    // Spaces made before ADR 0015 kept their notes straight in .strukt/: move them to local/.
    void core
      .moveSpaceNotes()
      .then(
        (moved) => moved.length && log.info({ spaces: moved.length }, 'space notes moved to .strukt/local'),
      )
      .catch((err: unknown) => log.warn({ err }, 'could not move space notes'));

    const previous = db.events.last(['daemon.started', 'daemon.stopped']);
    let recovered: string[] = [];
    if (previous?.type === 'daemon.started') {
      recovered = core.spaces.pauseWorking('daemon_stopped_unexpectedly');
      db.events.append({
        type: 'daemon.recovered',
        data: { previousPid: previous.data.pid ?? null, pausedSpaces: recovered },
      });
      log.warn({ paused: recovered.length }, 'previous run stopped unexpectedly; working spaces paused');
    }

    // Spaces whose ports sit in macOS's ephemeral range move below it, unless something runs on them.
    void core.spaces
      .movePortsOutOfEphemeral()
      .then((moved) => moved.length && log.info({ moved }, 'moved space ports out of the ephemeral range'))
      .catch((err: unknown) => log.warn({ err }, 'could not move space ports'));

    const startedAt = Date.now();
    let lastActivityAt = startedAt;
    let stopping: Promise<void> | null = null;
    let stopRequest: StopReason | null = null;
    let resolveStopped!: (reason: StopReason) => void;
    const stopped = new Promise<StopReason>((resolve) => (resolveStopped = resolve));

    let todayEngine: TodayEngine | null = null;
    const control: Omit<DaemonControl, 'connections'> = {
      pid: process.pid,
      version: DAEMON_VERSION,
      build: DAEMON_BUILD,
      startedAt,
      dataDir: paths.home,
      secretStore,
      lastTickAgeMs: () => {
        const last = engine.stats().lastTickAt;
        return last === null ? null : Date.now() - last;
      },
      requestStop: (reason) => {
        log.info({ reason }, 'stop requested');
        stopRequest = 'asked';
        // The engine's stop check acts on it; give the call that asked time to get its answer.
        setTimeout(() => engine.nudge(), 25);
      },
      markUserActive: () => {
        lastActivityAt = Date.now();
        housekeeping.markActive(lastActivityAt);
      },
      noteCall: () => {
        lastActivityAt = Date.now();
      },
      housekeeping: () => housekeeping.status(Date.now()),
      catchUp: () => catchUp('asked'),
      logFile: paths.daemonLog,
      preview,
      // A copy of your data for a dev preview build, next to the real folder (never from a preview).
      previewCopy: () => {
        if (preview) throw new Error('A preview makes no copies of its own.');
        return copyForPreview(db, paths.home);
      },
      away: () => housekeeping.isAway(Date.now()),
      power: (state) => sleepWatch.power(state),
      todayChanged: () => todayEngine?.changed(),
    };

    // The memory governor: on by default on macOS; tests and the simulator pass fakes.
    const live: LiveGovernor | null =
      preview || options.governor === false || (process.platform !== 'darwin' && !options.governor)
        ? null
        : startGovernor(core, log.child({ part: 'governor' }), {
            deps: { ...(ptys ? { tagged: () => ptys.tagged() } : {}), ...options.governor },
            onPressure: () => engine.nudge(),
            watch: !options.governor,
            frozenFile: join(paths.home, 'governor-frozen.json'),
          });
    const gov = live?.governor;
    // Thread and sub-agent limits, agents holding their next step, chat holds and paused refreshes follow the
    // governor's level. With Pace work by memory off it reads OK, and turns wait for a work slot
    // instead (ADR 0038).
    if (gov) {
      core.memory.use(() => gov.controlLevel());
      core.memory.useSlots((spaceId, take) => {
        const turn = gov.slotFor(spaceId, Date.now(), take);
        return turn.go ? null : { place: turn.place, waiting: turn.waiting };
      });
      memoryFine = () => {
        const st = gov.status(Date.now());
        if (!st.pacing) return true;
        return st.memory.level === 'ok' && st.memory.free >= st.memory.thresholds.startAt;
      };
    }
    const governorEngineSteps: EngineStep[] = gov ? governorSteps(gov) : [];

    // Local diagnostics (ADR 0033): off until you turn them on; sampling waits at critical memory.
    const diagnostics = startDiagnostics({
      core,
      dir: paths.diagnostics,
      log: log.child({ part: 'diagnostics' }),
      // Pacing off: sampling goes on whatever the level (ADR 0038).
      level: () => (gov ? gov.controlLevel() : null),
      sources: {
        engine: () => processVitals(),
        ...(gov ? { governor: () => ({ status: gov.status(Date.now()), usage: gov.usage() }) } : {}),
        editor: () => {
          const st = editorControl.status();
          return { state: st.state, restarts: st.restarts, generation: st.generation };
        },
        steps: () => engine.stats().steps,
        codeRuns: () => codeRuns.drain() as Record<string, unknown> | null,
      },
    });
    // Sleep and wake (F-006): calls in flight stop, the recorder leaves the span out of its
    // timings, and the connection is checked again before calls try once more.
    const sleepWatch = startSleepWatch({
      interrupts,
      checkOnline: async () => (connectivity.status().watching ? (await connectivity.check()).online : true),
      onSleep: ({ from, to }) => {
        diagnostics.recorder.noteSleep(from, to);
        db.events.append({ type: 'engine.slept', data: { ms: to - from } });
        log.info({ ms: to - from }, 'the Mac slept');
      },
      watch: options.sleepWatch !== false,
    });
    const governorJobs: HousekeepingJob[] = gov
      ? [
          { name: 'hung commands', intervalMs: 60_000, run: () => void gov.stopHung(Date.now()) },
          { name: 'stray processes', intervalMs: 15_000, run: () => void gov.stopStrays(Date.now()) },
          {
            name: 'memory samples',
            intervalMs: 60 * 60_000,
            run: () => void createSampleStore(core.database).prune(Date.now()),
          },
        ]
      : [];

    // Home (D12): its tools call the router with the API's own context, set once it exists.
    let callRouter: ((path: string, input: unknown) => Promise<unknown>) | null = null;
    const home = createHome({
      database: db,
      core,
      procedures: () => listProcedures(),
      call: (path, input) => {
        if (!callRouter) throw new Error('The engine is still starting.');
        return callRouter(path, input);
      },
      cwd: join(paths.home, 'home'),
      vitals: () => {
        if (!gov) return null;
        return homeVitals(gov.status(Date.now()));
      },
      onError: (err, context) => log.warn({ err, context }, 'home problem'),
      // A project chat lists and gets the servers that reach its project (D18.2).
      servers: (projectId) =>
        mcp
          .serversFor(projectId)
          .filter((m) => m.enabled && !m.off && m.repoState === 'ok')
          .map((m) => ({ id: m.id, name: m.displayName, status: m.status })),
      // Home itself (no project) gets only the app-wide servers: a project's servers stay in that
      // project. App dashboards still read them, through the router's tools and that project.
      // In code mode the chat gets run_code instead of the servers themselves.
      mcpServers: (projectId) => (codeModeFor('chat', projectId) ? {} : mcp.agentServers(projectId)),
      mcpInstructions: (projectId) =>
        codeModeFor('chat', projectId) ? codeInstructionsFor(projectId) : agentMcpInstructions(projectId),
      mcpTools: (projectId) => mcp.agentToolTiers(projectId),
      // API sources with the same reach: anything but a GET makes a confirmation card that runs
      // mcp.callApi once you confirm it.
      extraTools: (projectId, confirm, requirement) => [
        ...(codeModeFor('chat', projectId)
          ? [
              codeModeTool({
                host: mcp,
                ...(projectId ? { projectId } : {}),
                requirement,
                calls: core.calls,
                purpose: projectId ? 'setup:chat' : 'home',
                stats: codeRuns,
                log: codeLog,
                signal: callSignal,
              }),
            ]
          : []),
        ...apiSourceTools(mcp, projectId, {
          ask: async ({ source, query, line }) => {
            const { actionId } = confirm({
              path: 'mcp.callApi',
              title: `Call ${source.name}`,
              description: `Sends ${line}. It can change things in ${source.name}. Strukt adds the sign-in itself.`,
              input: { id: source.id, query, ...(projectId ? { projectId } : {}) },
            });
            return {
              text: `Asked the user to confirm the call to ${source.name} (card ${actionId}). Nothing was sent yet. You will hear whether they confirmed it with their next message. Don't ask again.`,
            };
          },
        }),
      ],
    });
    // The daily chapter, the morning brief and digests (D12.4).
    const homeJobs: HousekeepingJob[] = [{ name: 'home', intervalMs: 5 * 60_000, run: () => home.tick() }];
    // Dashboards (D18.5): read-only MCP calls on each source's interval, no AI tokens.
    let housekeepingRef: Housekeeping | null = null;
    const dashboards = startDashboards({
      core,
      mcp,
      home: paths.home,
      log: log.child({ part: 'dashboards' }),
      away: (now) => housekeepingRef?.isAway(now) ?? false,
      ...(options.dashboardSpecs ? { specs: options.dashboardSpecs } : {}),
    });

    const housekeeping = createHousekeeping({
      jobs: [
        ...(options.housekeepingJobs ?? defaultHousekeepingJobs(core)),
        ...governorJobs,
        ...homeJobs,
        dashboards.job,
        // Home's shared dashboards (ADR 0033): the repo is fetched so every Mac shows the same
        // version. Slower while you're away and in low-bandwidth mode, never while offline, and
        // skipped while memory is critical. The window also fetches when it comes to the front.
        {
          name: 'home-dashboards',
          intervalMs: 5 * 60_000,
          network: true,
          lowBandwidth: 30 * 60_000,
          run: async () => {
            const level = core.memory.level();
            if (level === 'critical' || level === 'emergency' || !core.homeDashboards.connected()) return;
            await core.homeDashboards.fetch();
          },
        },
        // The price table (D24.4): read once a day while a text generator or Codex is on, never offline or
        // in low-bandwidth mode. A conditional request: an unchanged list costs a few bytes.
        {
          name: 'prices',
          intervalMs: 60 * 60_000,
          network: true,
          lowBandwidth: 'off',
          run: async () => {
            if (generatorOn()) await priceTable.refresh();
          },
        },
        // Signed-in MCP servers: access tokens refreshed before they run out, so a space's agent,
        // which reads its token from the Keychain when it starts, never gets a stale one.
        {
          name: 'mcp-tokens',
          intervalMs: 5 * 60_000,
          slowWhenAway: false,
          network: true,
          // Running sessions get a refreshed token at once, not only the next session.
          run: async () => {
            const { refreshed } = await mcp.refreshTokens();
            if (refreshed.length) await core.ai.runtime.refreshMcpServers(refreshed);
          },
        },
      ],
      log,
      awayAfterMs: config.housekeeping.awayAfterMinutes * 60_000,
      slowdown: config.housekeeping.awaySlowdown,
      network: () => ({ offline: core.travel.offline(), lowBandwidth: core.travel.lowBandwidth() }),
      onRun: (name, ms, ok) => diagnostics.recorder.noteHousekeeping(name, ms, ok),
    });
    housekeepingRef = housekeeping;

    /** The catch-up refresh (D16.4): back online, or out of low-bandwidth mode. */
    async function catchUp(why: 'online' | 'asked' | 'mode'): Promise<void> {
      const started = Date.now();
      await housekeeping.catchUp(started);
      db.events.append({ type: 'travel.caught_up', data: { why, ms: Date.now() - started } });
    }
    core.travel.onChange((mode) => {
      engine.nudge();
      if (mode !== 'offline')
        void catchUp('online').catch((err: unknown) => log.warn({ err }, 'catch-up failed'));
    });

    const idleMs = config.daemon.idleShutdownMinutes * 60_000;
    // The plan's full order is: stop check, honor pauses, connectivity, pick up resumed work,
    // govern memory, resume waiting spaces, admit one queued item, tidy queue, keep awake,
    // update check, idle check. Later deliveries add their steps in that order.
    const steps: EngineStep[] = [
      {
        name: 'stop check',
        run: () => {
          if (stopRequest) void stop(stopRequest);
        },
      },
      {
        // The connection check, when it is due (D16.1).
        name: 'connectivity',
        run: async ({ now }) => {
          if (connectivity.due(now)) await connectivity.check();
        },
      },
      ...(options.extraSteps ?? []),
      // Dev preview, lock 1: the engine does no work (no held messages, admission or housekeeping).
      ...(preview
        ? []
        : [
            {
              // Messages held for the connection, a usage limit or a budget go once nothing
              // holds them (D16); budget notices that are due go out here too.
              name: 'deliver held messages',
              everyMs: DELIVER_HELD_MS,
              run: async () => {
                core.limits.tick();
                core.budgets.tick();
                await core.ai.runtime.releaseHeld();
              },
            },
            // The governor admits one queued item per tick through core.startQueued.
            ...governorEngineSteps,
            { name: 'housekeeping', run: ({ now }: { now: number }) => housekeeping.tick(now) },
            {
              // Each open config space's .strukt/ is watched (ADR 0044): edits there show on
              // this Mac. The tick starts and stops watchers and catches a missed change.
              name: 'config spaces',
              everyMs: CONFIG_SPACE_SYNC_MS,
              run: async () => {
                await core.configSpaces.tick();
              },
            },
            {
              // A project workflow whose file a pull or a branch switch removed from the repo is
              // removed too, once the repo has settled, with a card offering a new one from it.
              name: 'repo workflows',
              everyMs: CONFIG_SPACE_SYNC_MS,
              run: () => core.workflows.syncRepos(),
            },
          ]),
      // The diagnostics recorder follows its setting and samples when one is due.
      { name: 'diagnostics', everyMs: 5000, run: ({ now }) => diagnostics.recorder.tick(now) },
      {
        name: 'idle check',
        run: ({ now }) => {
          if (idleMs <= 0 || stopping) return;
          if (core.hasActiveWork() || server.connections() > 0) {
            lastActivityAt = now;
            return;
          }
          if (now - lastActivityAt >= idleMs) void stop('idle');
        },
      },
    ];
    const engine = createEngine({
      steps,
      log,
      tickMs: config.engine.tickMs,
      stepTimeoutMs: config.engine.stepTimeoutMs,
    });

    // The daemon owns the editor server: started when the first editor opens, stopped with it.
    const editorRoot = join(paths.home, 'editor');
    const editor =
      options.editor ??
      createRehSupervisor({
        root: editorRoot,
        log: log.child({ part: 'editor' }),
        // A space's terminal keeps the server up with no editor open (R3-4).
        holdIdle: (pid) => serverHasTerminals(pid),
      });
    const editorControl = createEditorControl({
      projectConfig: (id) => core.projectConfigRef(id),
      editor,
      root: editorRoot,
      log: log.child({ part: 'editor' }),
      ...(options.vscode ? { vscode: options.vscode } : {}),
      ...(options.lookupExtension ? { lookupExtension: options.lookupExtension } : {}),
      ...(options.editorDefaultLook === false ? { defaultLook: false } : {}),
    });

    // Today (ADR 0078): one scheduler, holding no timer while Today is off.
    todayEngine = startToday(core, log.child({ part: 'today' }));

    // An archived space's folder goes away: its run command and terminals stop with it (R3-4).
    const stopWithSpace = db.events.subscribe((event) => {
      if (event.type !== 'space.archived' || !event.subjectId) return;
      const spaceId = event.subjectId;
      editorContexts.forget(spaceId);
      setImmediate(() => {
        void run
          .stop(spaceId)
          .catch((err: unknown) => log.warn({ err, spaceId }, 'could not stop the run command'));
        const folder = typeof event.data.folder === 'string' ? event.data.folder : null;
        void ptys
          ?.closeSpace(spaceId)
          .catch((err: unknown) => log.warn({ err, spaceId }, "could not close the space's terminals"));
        // Terminals an editor from before ADR 0064 started.
        if (process.platform === 'darwin')
          void stopTerminalsOf(spaceId, folder, log.child({ part: 'terminals' }));
      });
    });

    const token = newToken();
    let apiServer: ApiServer | null = null;
    const context: ApiContext = {
      core,
      log,
      daemon: { ...control, connections: () => apiServer?.connections() ?? 0 },
      editor: editorControl,
      run,
      editorContext: editorContexts,
      // Stop terminals from a heavy-terminals mark (ADR 0053): the same stop as archiving uses.
      ...(ptys ? { terminals: terminalControl(ptys) } : {}),
      ...(gov ? { governor: governorControl(gov, core) } : {}),
      // Ports and URLs a space listens on (D34.1): sockets are read on macOS only.
      ...(process.platform === 'darwin'
        ? {
            listening: createListening({
              run,
              ptys,
              portStart: (spaceId) => core.spaces.get(spaceId).portStart ?? null,
              processes: () => nativeProcessSource().list(),
              ...(gov
                ? {
                    governed: (spaceId: string) =>
                      (gov.usage()?.groups ?? [])
                        .filter((g) => g.spaceId === spaceId)
                        .flatMap((g) => g.processes.map((p) => p.pid)),
                  }
                : {}),
            }),
          }
        : {}),
      mcp,
      skills,
      home,
      dashboards: dashboards.service,
      diagnostics: diagnostics.control,
    };
    callRouter = routerCall(context);
    const server = await startApiServer({ socketPath: paths.socket, token, context });
    apiServer = server;
    const info: RuntimeInfo = {
      pid: process.pid,
      socket: paths.socket,
      token,
      version: DAEMON_VERSION,
      build: DAEMON_BUILD,
      startedAt,
    };
    writeRuntimeInfo(paths, info);
    db.events.append({
      type: 'daemon.started',
      data: { pid: process.pid, version: DAEMON_VERSION, build: DAEMON_BUILD },
    });
    log.info(
      { pid: process.pid, socket: paths.socket, version: DAEMON_VERSION, build: DAEMON_BUILD },
      'daemon started',
    );

    engine.start();
    // Install the editor server now (from the tarball shipped with the app, or fetched by
    // `pnpm install`), so the first editor only has to start it.
    if (options.prepareEditor)
      void editor
        .prepare()
        // Then the default look, so the first editor already has it.
        .then(() => editorControl.setUpLook())
        .catch((error: unknown) =>
          log.warn(
            { err: error instanceof Error ? error.message : String(error) },
            'editor server not installed yet',
          ),
        );

    function stop(reason: StopReason): Promise<void> {
      stopping ??= (async () => {
        log.info({ reason }, 'daemon stopping');
        sleepWatch.stop();
        await engine.stop();
        // Nothing stays frozen and the Mac may sleep once the engine is gone.
        try {
          live?.close();
        } catch (error) {
          log.error({ err: error }, 'could not close the governor');
        }
        // Agent sessions end with the daemon; a running turn is recorded as interrupted.
        await home.shutdown().catch((err: unknown) => log.error({ err }, 'could not end the Home session'));
        await core.shutdown().catch((err: unknown) => log.error({ err }, 'could not end AI sessions'));
        await mcp.close().catch((err: unknown) => log.error({ err }, 'could not close MCP servers'));
        setHttpCallRecorder(undefined);
        setNetworkWatch(undefined);
        try {
          const paused = core.spaces.pauseWorking('daemon_stopped');
          db.events.append({ type: 'daemon.stopped', data: { reason, pausedSpaces: paused } });
        } catch (error) {
          log.error({ err: error }, 'could not record the stop');
        }
        await server.close();
        stopWithSpace();
        todayEngine?.stop();
        await run
          .stopAll()
          .catch((error: unknown) => log.error({ err: error }, 'could not stop run commands'));
        await ptys
          ?.closeAll()
          .catch((error: unknown) => log.error({ err: error }, 'could not close terminals'));
        await editor
          .stop()
          .catch((error: unknown) => log.error({ err: error }, 'could not stop the editor server'));
        removeRuntimeInfo(paths, process.pid);
        try {
          diagnostics.recorder.close();
        } catch (error) {
          log.error({ err: error }, 'could not stop the diagnostics recorder');
        }
        db.close();
        releaseLock();
        log.info({ reason }, 'daemon stopped');
        log.flush();
        resolveStopped(reason);
      })();
      return stopping;
    }

    return {
      status: 'running',
      info,
      core,
      boot: ctx,
      server,
      engine,
      housekeeping,
      editor,
      governor: live,
      home,
      mcp,
      dashboards: dashboards.service,
      skills,
      diagnostics: diagnostics.recorder,
      recovered,
      stopped,
      stop,
    };
  } catch (error) {
    database?.close();
    releaseLock();
    throw error;
  }
}
