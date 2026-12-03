import {
  connectionLost,
  createEngineLink,
  ensureDaemon,
  probeDaemon,
  stopDaemon,
  type DaemonClient,
} from '@strukt/api/client';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  BRIDGE_EVENTS,
  BRIDGE_QUERIES,
  BRIDGE_WRITES,
  CLAUDE_ACCOUNT_ID,
  engineHelperFromResources,
  isSecretValue,
  parseFlow,
  parseRequestRules,
  parseScreenSizes,
  SETTINGS_CATALOG,
  struktPaths,
  type BridgeEvent,
  type BridgeQuery,
  type BridgeWrite,
  type EngineStatus,
  type TerminalStreamChunk,
} from '@strukt/shared';

let client: DaemonClient | undefined;
let status: EngineStatus = 'connecting';
/** Why the last connect failed, for the window's Engine not running screen. */
let problem: string | null = null;
const statusListeners = new Set<(status: EngineStatus) => void>();

export const engineStatus = (): EngineStatus => status;

function setStatus(next: EngineStatus): void {
  if (next === 'connected') problem = null;
  if (next === status) return;
  status = next;
  for (const l of statusListeners) l(next);
}

/** Runs `listener` on every change of the engine status, for the windows. Returns the unsubscribe. */
export function onEngineStatus(listener: (status: EngineStatus) => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/** What the window's Engine not running screen shows: the last problem and where the log is. */
export const engineProblem = (): { error: string | null; log: string } => ({
  error: status === 'connected' ? null : problem,
  log: struktPaths().daemonLog,
});

/**
 * A call that fails because the engine is gone (its socket refuses, or it restarted and no
 * longer takes this token) tells the link to check now instead of waiting for the stream.
 */
function watched<T>(call: Promise<T>): Promise<T> {
  return call.catch((error: unknown) => {
    if (connectionLost(error)) link.suspect();
    throw error;
  });
}

/**
 * The daemon this app starts when none answers: the bundled `runtime/dist/daemon.mjs` in a
 * packaged app, the daemon's TypeScript source in development. Remembered by the first connect,
 * so a restart starts the same one.
 */
let daemonEntry: string | undefined;
/**
 * The program that runs it: the engine helper in a packaged app that has one (ADR 0024), else
 * undefined for the app binary in Node mode (`pnpm dev`, a build without the helper).
 */
let daemonRunner: string | undefined;

/**
 * The engine helper a packaged app starts its engine with, or undefined when it has none and
 * runs the engine as its own binary in Node mode.
 */
export function engineRunner(
  packaged: boolean,
  resourcesPath: string,
  exists: (file: string) => boolean = existsSync,
): string | undefined {
  if (!packaged) return undefined;
  const helper = engineHelperFromResources(resourcesPath);
  return exists(helper) ? helper : undefined;
}

/**
 * Connects the app to the background engine, starting it first when nothing answers on the
 * socket (`ensureDaemon`): detached in its own process group, run by the engine helper (or the
 * app binary as Node in a build without it),
 * so it keeps running after the window closes or the app quits. A second app or CLI finds the
 * running one through the socket. Without an entry it only connects. The token never leaves the
 * main process.
 */
export async function connectEngine(entry?: string, runner?: string): Promise<EngineStatus> {
  if (entry) {
    daemonEntry = entry;
    daemonRunner = runner;
  }
  if (status === 'connected') return status;
  setStatus('connecting');
  await link.start();
  return status;
}

const connectedListeners = new Set<() => void>();

/**
 * Calls `listener` each time the app connects to an engine: the first time, and again after the
 * engine stopped and one runs again (engineLink.ts).
 */
export function onEngineConnected(listener: () => void): () => void {
  connectedListeners.add(listener);
  if (status === 'connected') listener();
  return () => connectedListeners.delete(listener);
}

/**
 * A reconnect only connects to an engine that runs. One that is busy or still starting is waited
 * for a little, so it isn't taken for gone.
 */
async function connectOrWait(onDisconnect: () => void) {
  for (let i = 0; i < 10; i++) {
    const found = await probeDaemon(struktPaths(), i ? 5000 : 2000, { onDisconnect });
    if (found.state === 'up') return found.connection;
    if (found.state === 'none') return null;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

/** The connection to the engine, kept across engine restarts (@strukt/api's engine link). */
const link = createEngineLink<DaemonClient>({
  async open(start, onDisconnect) {
    try {
      const conn =
        start && daemonEntry
          ? await ensureDaemon({
              entry: daemonEntry,
              // The helper is plain Node; without it the app binary runs as Node.
              ...(daemonRunner ? { execPath: daemonRunner, electron: false } : {}),
              // Source entries run through tsx; the bundled one needs no loader.
              ...(/\.[cm]?ts$/.test(daemonEntry) ? { loader: createRequire(__filename).resolve('tsx') } : {}),
              onDisconnect,
            })
          : await connectOrWait(onDisconnect);
      if (!conn) {
        problem ??= 'Nothing answers on the engine socket.';
        setStatus('offline');
        return null;
      }
      return { client: conn.client, pid: conn.info.pid, close: () => conn.client.close() };
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      console.error('[strukt] engine unavailable:', problem);
      setStatus('offline');
      return null;
    }
  },
  async probe() {
    const found = await probeDaemon(struktPaths(), 2000);
    if (found.state === 'none') return null;
    // A busy engine is the same engine, not a gone one.
    if (found.state !== 'up') return found.pid;
    await found.connection.client.close().catch(() => {});
    return found.connection.info.pid;
  },
  connected(c) {
    client = c;
    setStatus('connected');
    eventSub = undefined;
    if (eventListeners.size) subscribeEvents();
    for (const l of connectedListeners) l();
  },
  lost() {
    eventSub?.unsubscribe();
    eventSub = undefined;
    client = undefined;
    setStatus('connecting');
  },
  setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
});

/**
 * Settings › Advanced › Restart the engine: asks the daemon to stop (a clean stop pauses working
 * spaces and records it), waits until it is gone and starts it again. The window confirms first
 * when work is running.
 */
export async function restartEngine(): Promise<EngineStatus> {
  if (!daemonEntry) throw new Error('This build only connects to an engine. Restart it where it runs.');
  await disconnectEngine();
  setStatus('connecting');
  await stopDaemon(struktPaths()).catch((error: unknown) => {
    console.error('[strukt] engine did not stop:', error instanceof Error ? error.message : error);
  });
  return connectEngine();
}

/** Whether this app starts its own engine (and so can restart it as its own build). */
export const canRestartEngine = (): boolean => daemonEntry !== undefined;

/** The connected daemon's version, build and whether work runs, for the version handshake. */
export async function engineHealth(): Promise<{
  version: string;
  build?: string | undefined;
  activeWork: boolean;
} | null> {
  if (!client || status !== 'connected') return null;
  const h = (await client.api.health.query()) as { version: string; build?: string; activeWork: boolean };
  return { version: h.version, build: h.build, activeWork: h.activeWork };
}

export const isBridgeQuery = (path: unknown): path is BridgeQuery =>
  typeof path === 'string' && (BRIDGE_QUERIES as readonly string[]).includes(path);

/** The engine client's procedure at a dotted path (one the caller has already checked). */
function procedure(path: string): {
  query: (input: unknown) => Promise<unknown>;
  mutate: (input: unknown) => Promise<unknown>;
} {
  return path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], client!.api) as {
    query: (input: unknown) => Promise<unknown>;
    mutate: (input: unknown) => Promise<unknown>;
  };
}

/** Runs an allowed read-only procedure for the renderer. */
export async function engineQuery(path: unknown, input: unknown): Promise<unknown> {
  if (!isBridgeQuery(path)) throw new Error('That procedure is not available to the app window.');
  input = checkQueryInput(path, input);
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  const out = await watched(procedure(path).query(input));
  if (path === 'projects.job') rememberMadeRepo(out);
  if (path === 'setup.state') rememberProjectFolders(out);
  return out;
}

/** Your project folders, as the engine names them, may take a clone or a new project. */
function rememberProjectFolders(state: unknown): void {
  const s = state as { codeFolder?: unknown; projectFolders?: unknown } | null;
  if (typeof s?.codeFolder === 'string' && s.codeFolder) rememberTargetFolder(s.codeFolder);
  if (Array.isArray(s?.projectFolders))
    for (const f of s.projectFolders) if (typeof f === 'string') rememberTargetFolder(f);
}

/**
 * A repo the engine cloned or made in your code folder may be added like one you picked: the
 * path comes from the engine's own record of the job, never from the window.
 */
export function rememberMadeRepo(result: unknown): void {
  const r = result as { state?: unknown; inspection?: { root?: unknown } | null; root?: unknown } | null;
  const root = r?.inspection?.root ?? (r && 'detection' in r ? r.root : undefined);
  if ((r?.state === undefined || r.state === 'done') && typeof root === 'string') rememberChosenRepo(root);
}

/** The Terminal script that finishes a clone or starter by hand, from the engine's record of it. */
export async function jobTerminalScript(jobId: unknown): Promise<string> {
  if (typeof jobId !== 'string' || !/^job_[A-Za-z0-9]{1,60}$/.test(jobId)) throw new Error('Bad job.');
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  const job = (await client.api.projects.job.query({ jobId })) as {
    manual: { cwd: string; command: string } | null;
  };
  if (!job.manual) throw new Error('That job has nothing to finish in Terminal.');
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    'clear',
    'echo "Finish here, then go back to Strukt."',
    'echo',
    `cd ${quote(job.manual.cwd)} || exit 1`,
    job.manual.command,
  ].join('\n');
}

export const isBridgeWrite = (path: unknown): path is BridgeWrite =>
  typeof path === 'string' && (BRIDGE_WRITES as readonly string[]).includes(path);

/** One field of a write's input: whether it may be left out and what a valid value is. */
interface Check {
  optional?: boolean;
  ok: (value: unknown) => boolean;
}
type Shape = Record<string, Check>;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** `publisher.name`, as Open VSX names extensions. */
const EXTENSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}\.[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const req = (ok: Check['ok']): Check => ({ ok });
const opt = (ok: Check['ok']): Check => ({ ok, optional: true });
const isId = (v: unknown) => typeof v === 'string' && ID.test(v);
const isText =
  (max = 100_000) =>
  (v: unknown) =>
    typeof v === 'string' && v.length > 0 && v.length <= max;
/**
 * An MCP server's secret: the Keychain store's shape (one line of printable characters), up to
 * the 4000 characters the MCP host takes.
 */
const isMcpSecret = (v: unknown) => isSecretValue(v, 4000);
/** A meeting's or an item's key: tracker keys, PR links and calendar ids, never control characters. */
const isRef = (max: number) => (v: unknown) =>
  typeof v === 'string' &&
  v.length >= 1 &&
  v.length <= max &&
  ![...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isEpoch = (v: unknown) => Number.isSafeInteger(v) && (v as number) > 0;
const isMinutes = (min: number, max: number) => (v: unknown) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isEmail = (v: unknown) => typeof v === 'string' && v.length <= 200 && /^[^\s@]+@[^\s@]+$/.test(v);
/** Text that may be empty (a command you cleared). */
const isTextOrEmpty =
  (max = 2000) =>
  (v: unknown) =>
    typeof v === 'string' && v.length <= max;
const isBool = (v: unknown) => typeof v === 'boolean';
/** A branch name, as the PR's base: no spaces, no leading dash. */
const isSha = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(v);
const isBranch = (v: unknown) => typeof v === 'string' && /^(?!-)[A-Za-z0-9._/-]{1,255}$/.test(v);
const isAcpAgentId = (v: unknown) => typeof v === 'string' && /^acp-[a-z0-9][a-z0-9-]{0,58}$/.test(v);
const isGeneratorId = (v: unknown) => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(v);
const isCount = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
/** Another Claude account's id (D22.3). */
const isAccountId = (v: unknown) => typeof v === 'string' && CLAUDE_ACCOUNT_ID.test(v);
/** A transcript entry's sequence number. */
const isSeq = (v: unknown) => Number.isInteger(v) && (v as number) >= 1;
/** A terminal's size in columns and rows. */
const isTermCols = (v: unknown) => Number.isInteger(v) && (v as number) >= 2 && (v as number) <= 1000;
const isTermRows = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 500;
const isSlotCount = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 16;
/** One of these values. The values stay on the check, so the drift test can compare them. */
const oneOf = (...values: unknown[]) => Object.assign((v: unknown) => values.includes(v), { values });
const listOf = (ok: Check['ok'], max: number) => (v: unknown) =>
  Array.isArray(v) && v.length <= max && v.every(ok);
const objectOf = (shape: Shape) => (v: unknown) => {
  try {
    copyShape(shape, v);
    return true;
  } catch {
    return false;
  }
};

/**
 * Repo folders you picked in the folder dialog. A write that adds a repo must name one of
 * these, so a window can never point the engine at a folder you didn't choose.
 */
const chosenRepos = new Set<string>();
export const rememberChosenRepo = (folder: string): void => void chosenRepos.add(folder);
const isChosenRepo = (v: unknown) => typeof v === 'string' && chosenRepos.has(v);

/**
 * Folders a clone or a new project may go in: ones you picked in the folder dialog, and your
 * project folders as the engine names them. Never a path the window made up.
 */
const targetFolders = new Set<string>();
export const rememberTargetFolder = (folder: string): void => void targetFolders.add(folder);
const isTargetFolder = (v: unknown) => typeof v === 'string' && targetFolders.has(v);

/** A clone's or starter's id, as the engine made it. */
const isJobId = (v: unknown) => typeof v === 'string' && /^job_[A-Za-z0-9]{1,60}$/.test(v);
/** A folder name in your code folder: no path, no dot folders. */
const isFolderName = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(v);
/** A new app's name, as starters take it. */
const isAppName = (v: unknown) => typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,99}$/.test(v);
const isAnswers = (v: unknown) =>
  Boolean(v) &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.entries(v as object).length <= 40 &&
  Object.entries(v as object).every(
    ([k, x]) => k.length <= 40 && (typeof x === 'boolean' || (typeof x === 'string' && x.length <= 100)),
  );
/** A starter and your answers; the engine checks each answer against the starter's questions. */
const STARTER: Shape = {
  starter: req(isText(120)),
  name: req(isAppName),
  answers: opt(isAnswers),
  packageManager: opt(oneOf('npm', 'pnpm', 'yarn', 'bun')),
};

const COMMANDS: Shape = {
  setup: opt(isTextOrEmpty()),
  run: opt(isTextOrEmpty()),
  checks: opt(isTextOrEmpty()),
};

/** A user snippet file's name: a snippet extension and no path (the editor's SNIPPET_NAME). */
const SNIPPET_FILE = /^[\p{L}\p{N}][\p{L}\p{N} ._()+@,'&-]{0,99}\.(json|code-snippets)$/u;
/** A file in a space's attachments folder, as `ai.attach` returned it. */
const isAttachmentPath = (v: unknown) =>
  typeof v === 'string' &&
  /^\.strukt\/local\/attachments\/[^/\0]{1,200}$/.test(v) &&
  !/^\.\.?$/.test(v.slice(26));
/** A file inside a repo's `.strukt/`, relative to it: no `..`, no absolute path, not `local/`. */
const isStruktPath = (v: unknown) =>
  typeof v === 'string' &&
  /^[A-Za-z0-9._-][A-Za-z0-9._/-]{0,299}$/.test(v) &&
  !v.split('/').some((s) => s === '' || s === '.' || s === '..') &&
  !v.startsWith('local/');
/** Base64 text, as a file's bytes come from the window. */
const isBase64 = (max: number) => (v: unknown) =>
  typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z0-9+/]+={0,2}$/.test(v);

const isNullableText = (max: number) => (v: unknown) => v === null || isTextOrEmpty(max)(v);
/** Text the engine's own parser reads without an error (screen sizes, flows, request rules). */
const parses = (max: number, parse: (text: string) => unknown) => (v: unknown) => {
  if (!isTextOrEmpty(max)(v)) return false;
  try {
    parse(v as string);
    return true;
  } catch {
    return false;
  }
};
const isStringMap = (v: unknown) =>
  Boolean(v) &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.entries(v as object).length <= 64 &&
  Object.entries(v as object).every(([k, x]) => k.length <= 200 && isTextOrEmpty(2000)(x));

/** An environment's fields; name and base branch are required when adding one. */
const ENVIRONMENT: Shape = {
  name: req(isText(60)),
  baseBranch: req(isText(200)),
  url: opt(isNullableText(2000)),
  queryParams: opt(isStringMap),
  previewUrlTemplate: opt(isNullableText(2000)),
  cmsWorkspace: opt(isNullableText(200)),
  referenceRepos: opt(listOf(isText(1024), 16)),
  notes: opt(isTextOrEmpty(20_000)),
  matchWords: opt(listOf(isText(60), 64)),
  featureToggle: opt(isNullableText(200)),
  useForNew: opt(isBool),
  longLived: opt(isBool),
  workflowId: opt((v) => v === null || isId(v)),
};
/** A tracker item's id, like `linear:HBR-12`. */
const WORK_ITEM = /^[a-z][a-z0-9-]{0,40}:[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$/;
const isWorkItem = (v: unknown) => typeof v === 'string' && WORK_ITEM.test(v);
/** Something a queued item can wait for: a queue item, a space or a tracker item. */
const isDependency = objectOf({
  itemId: req((v) => isId(v) || isWorkItem(v)),
  policy: opt(oneOf('ready_for_review', 'handed_off', 'merged')),
});
const QUEUE_OPTIONS: Shape = {
  environmentId: opt(isId),
  instructions: opt(isTextOrEmpty(100_000)),
  runMode: opt(oneOf('normal', 'fast')),
  decideMode: opt(oneOf('ask', 'auto')),
  autonomy: opt(oneOf('light', 'medium', 'full')),
  startOption: opt(oneOf('start', 'set_up_and_wait')),
  mode: opt(oneOf('editor', 'ai')),
  dependsOn: opt(listOf(isDependency, 16)),
  saveForLater: opt(isBool),
};
/** A scheduled brief's fields (D34.3): when it adds itself and how it runs. */
const TRIGGER_FIELDS: Shape = {
  instructions: opt(isTextOrEmpty(100_000)),
  everyMinutes: opt((v) => Number.isInteger(v) && (v as number) >= 5 && (v as number) <= 60 * 24 * 31),
  cron: opt(isText(200)),
  event: opt(
    oneOf(
      'pr_merged',
      'pr_closed',
      'pr_checks_failed',
      'review_requested',
      'tracker_item_assigned',
      'tracker_item_came_back',
    ),
  ),
  anyProject: opt(isBool),
  environmentId: opt((v) => v === null || isId(v)),
  runMode: opt(oneOf('normal', 'fast')),
  decideMode: opt(oneOf('ask', 'auto')),
  autonomy: opt(oneOf('light', 'medium', 'full')),
  startOption: opt(oneOf('start', 'set_up_and_wait')),
  mode: opt(oneOf('editor', 'ai')),
};
/** Settings the window may change, and what a value of each looks like. */
const WINDOW_SETTINGS: Record<string, Check['ok']> = {
  'workflow.default': isId,
  'requirements.review': isBool,
  'requirements.wrapUpNote': isBool,
  'ai.explain': isBool,
  'prs.openDraft': isBool,
  'prs.oneCommit': isBool,
  'prs.fixConflicts': isBool,
  'prs.keepUpToDate': isBool,
  'prs.watch': oneOf('blocks_merge', 'everything', 'nothing'),
  'prs.ciWaitMinutes': (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 120,
  'prs.evidence': isBool,
  'verify.preview': isBool,
  'verify.sizes': parses(500, parseScreenSizes),
  'verify.tolerance': (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100,
  'verify.paths': (v) =>
    isTextOrEmpty(2000)(v) &&
    (v as string)
      .split(/[,\n]+/)
      .map((x) => x.trim())
      .filter(Boolean)
      .every((x) => x.startsWith('/')),
  'verify.nonUiFiles': isTextOrEmpty(2000),
  'verify.waitFor': isTextOrEmpty(500),
  'verify.flow': parses(5000, (t) => parseFlow(t)),
  'verify.commitHeader': (v) => v === '' || (typeof v === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(v)),
  'verify.testEmail': (v) => v === '' || (typeof v === 'string' && /^[^\s@]{1,100}@[^\s@]{1,99}$/.test(v)),
  'verify.realDataRequests': parses(5000, parseRequestRules),
};

/** Settings › Code Review's controls, and what a value of each looks like. */
const REVIEW_SETTINGS: Record<string, Check['ok']> = {
  'review.sync': isBool,
  'review.syncOff': (v) => Array.isArray(v) && v.length <= 32 && v.every(isId),
  'review.preReview': isBool,
  'review.model': (v) => v === '' || isId(v),
  'review.effort': oneOf('default', ...EFFORTS),
  'review.runTests': oneOf('ask', 'never'),
};
/**
 * Settings Settings' pages change through `settings.set`: every key the settings catalog shows,
 * with a plain value (the daemon checks the exact range). Low-bandwidth mode and setup's own
 * keys have their own calls.
 */
const CATALOG_KEYS = new Set(SETTINGS_CATALOG.map((e) => e.key));
const isPlainValue = (v: unknown) =>
  typeof v === 'boolean' ||
  (typeof v === 'number' && Number.isFinite(v)) ||
  isTextOrEmpty(5000)(v) ||
  (Array.isArray(v) && v.length <= 64 && v.every((x) => isTextOrEmpty(200)(x)));
const isScope = (v: unknown) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (o.scope === 'global') return Object.keys(o).length === 1;
  return (o.scope === 'project' || o.scope === 'space') && isId(o.id) && Object.keys(o).length === 2;
};
const isEditorKey = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_.@[\]-]{1,200}$/.test(v);
const isEditorLevel = (v: unknown) =>
  !!v &&
  typeof v === 'object' &&
  ((v as { scope?: unknown }).scope === 'app'
    ? Object.keys(v).length === 1
    : isScope(v) && (v as { scope: string }).scope !== 'global');
/** A JSON value an editor setting can hold, kept small. */
const isJsonValue = (v: unknown) => {
  try {
    return JSON.stringify(v).length <= 20_000;
  } catch {
    return false;
  }
};
/** A dashboard spec object, kept small; the daemon checks it against the spec. */
const isDashboardSpec = (v: unknown) => isSmallObject(v);
/** A plain object, kept small (a dashboard spec, one source); the daemon checks what it holds. */
const isSmallObject = (v: unknown) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  try {
    return JSON.stringify(v).length <= 200_000;
  } catch {
    return false;
  }
};
const isCatalogKey = (v: unknown) => typeof v === 'string' && (CATALOG_KEYS.has(v) || v === 'queue.paused');
/** A settings file from Settings › Advanced › Import, read in the window. */
const isSettingsFile = (v: unknown) => typeof v === 'string' && v.length >= 2 && v.length <= 5_000_000;
const MCP_IMPORT_PICK = objectOf({
  source: req(oneOf('claude-code', 'claude-desktop', 'vscode')),
  name: req(isText(200)),
  category: opt(
    oneOf(
      'tracker',
      'code_host',
      'agent',
      'cms',
      'email',
      'observability',
      'docs',
      'design',
      'database',
      'messaging',
      'other',
    ),
  ),
});

/** Home's settings the window may change, with what each accepts. */
const HOME_SETTINGS: Record<string, Check['ok']> = {
  'home.dailyChapter': isBool,
  'home.suggestChapter': isBool,
  'home.autoChapter': isBool,
  'home.morningBrief': isBool,
  'home.briefAt': (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
  'home.digestMinutes': (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1440,
};
const MEMORY_GROUP = oneOf('you', 'projects', 'rules');
/**
 * Setup cards (WP4): the tracker and team or the model you picked, or what a shared flow the
 * card opened made (a server added, a ticket filed). Never a secret.
 */
const SETUP_CARD_CONFIRM: Shape = {
  link: opt(objectOf({ tracker: req(isText(100)), team: req((v) => v === null || isText(200)(v)) })),
  model: opt(objectOf({ model: req(isId), effort: req((v) => v === null || EFFORTS.includes(v as string)) })),
  done: opt(
    objectOf({
      serverId: opt(isText(100)),
      ticket: opt(objectOf({ key: req(isText(100)), url: req(isTextOrEmpty(2000)) })),
    }),
  ),
  // A key card's env file: a path and a name the card offered. The daemon reads the value.
  fromEnv: opt(
    objectOf({
      projectId: req(isId),
      path: req(isText(500)),
      variable: req((v) => typeof v === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(v)),
    }),
  ),
};
/** A path inside a PR: relative, no `..`. The daemon checks it is a file the PR changes. */
const isPrPath = (v: unknown) =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= 1024 &&
  !v.startsWith('/') &&
  !v.includes('\0') &&
  !v.split('/').includes('..');
const isLine = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000_000;
const isVerdict = oneOf('approve', 'request_changes', 'comment');
/** A PR link; the daemon reads it with each code host's own parser. */
const isPrLink = (v: unknown) => typeof v === 'string' && /^https:\/\/\S{3,1990}$/.test(v.trim());

/** A review finding: F1, F2… */
const isFindingId = (v: unknown) => typeof v === 'string' && /^F\d{1,3}$/.test(v);
/** An MCP server's id: a slug. */
const isServerId = (v: unknown) => typeof v === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(v);
const isEnvName = (v: unknown) => typeof v === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(v);
const isHeaderName = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v);
const mapOf = (key: (k: string) => boolean, value: Check['ok'], max: number) => (v: unknown) =>
  Boolean(v) &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v as object).length <= max &&
  Object.entries(v as object).every(([k, x]) => key(k) && value(x));
/** The exact command or URL of an MCP server; the daemon checks it again in full. */
const isServerConfig = (v: unknown) =>
  objectOf({
    transport: req(oneOf('stdio')),
    command: req((x) => typeof x === 'string' && /^[A-Za-z0-9_./@+-]{1,512}$/.test(x)),
    args: opt(listOf(isTextOrEmpty(2000), 64)),
    env: opt(mapOf(isEnvName, isTextOrEmpty(4000), 64)),
    secretEnv: opt(listOf(isEnvName, 32)),
  })(v) ||
  objectOf({
    transport: req(oneOf('http', 'sse')),
    url: req((x) => typeof x === 'string' && /^https?:\/\//.test(x) && x.length <= 2000),
    headers: opt(mapOf(isHeaderName, isTextOrEmpty(4000), 32)),
    secretHeaders: opt(listOf(objectOf({ name: req(isHeaderName), prefix: opt(isTextOrEmpty(20)) }), 16)),
    oauth: opt(isBool),
  })(v) ||
  isApiConfig(v);
const isQueryName = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_.[\]-]{1,64}$/.test(v);
const isApiPath = (v: unknown) =>
  typeof v === 'string' && v.length <= 200 && /^\$(\.[A-Za-z_][\w-]*|\[\d{1,4}\])*$/.test(v);
const isJsonBody = (v: unknown) => {
  try {
    return v !== undefined && JSON.stringify(v).length <= 20_000;
  } catch {
    return false;
  }
};
/** An API source's request (ADR 0028); the daemon checks it again in full, the guard too. */
const isApiConfig = objectOf({
  transport: req(oneOf('api')),
  url: req((x) => typeof x === 'string' && /^https?:\/\//.test(x) && x.length <= 2000),
  method: opt(oneOf('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  auth: opt(
    (a) =>
      objectOf({ type: req(oneOf('none', 'bearer')) })(a) ||
      objectOf({ type: req(oneOf('header')), name: req(isHeaderName) })(a) ||
      objectOf({ type: req(oneOf('basic')), username: req(isText(200)) })(a) ||
      objectOf({ type: req(oneOf('query')), name: req(isQueryName) })(a),
  ),
  headers: opt(mapOf(isHeaderName, isTextOrEmpty(4000), 32)),
  secretHeaders: opt(listOf(isHeaderName, 16)),
  query: opt(mapOf(isQueryName, isTextOrEmpty(2000), 32)),
  secretQuery: opt(listOf(isQueryName, 16)),
  body: opt(isJsonBody),
  timeoutMs: opt((x) => Number.isInteger(x) && (x as number) >= 1000 && (x as number) <= 120_000),
  pagination: opt(
    (p) =>
      objectOf({ style: req(oneOf('none')) })(p) ||
      objectOf({ style: req(oneOf('next-link')), items: req(isApiPath), next: opt(isApiPath) })(p) ||
      objectOf({
        style: req(oneOf('cursor')),
        items: req(isApiPath),
        cursor: req(isApiPath),
        param: req(isQueryName),
      })(p) ||
      objectOf({
        style: req(oneOf('page')),
        items: req(isApiPath),
        param: req(isQueryName),
        start: opt((x) => x === 0 || x === 1),
      })(p),
  ),
  maxPages: opt((x) => Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 20),
  refresh: opt((x) => typeof x === 'string' && /^\d{1,4}[mhd]$/.test(x)),
});
const isSkillSource = (v: unknown) =>
  typeof v === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v) && !v.split('/').includes('..');
const isSkillName = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(v);
/** `global`, or a project's id. */
const isSkillScope = (v: unknown) => v === 'global' || isId(v);
const MCP_CATEGORIES = [
  'tracker',
  'code_host',
  'agent',
  'cms',
  'email',
  'observability',
  'docs',
  'design',
  'database',
  'messaging',
  'other',
];
const MCP_SERVER: Shape = {
  id: opt(isServerId),
  displayName: req(isText(80)),
  source: opt(oneOf('registry', 'manual', 'recommended')),
  registryName: opt(isText(200)),
  config: req(isServerConfig),
};
const FEATURE_IDS = ['home', 'work', 'reviews', 'activity', 'skills', 'time', 'travel', 'today', 'people'];

const partial = (shape: Shape): Shape =>
  Object.fromEntries(Object.entries(shape).map(([k, c]) => [k, { ...c, optional: true }]));

/** A reference's fields; name and source are required when adding one. */
const REFERENCE: Shape = {
  name: req(isText(80)),
  src: req(isText(2000)),
  role: opt(oneOf('source', 'target', 'context', 'compare')),
  branch: opt(isNullableText(200)),
  folder: opt(isNullableText(500)),
  run: opt(isNullableText(2000)),
  copy: opt(isBool),
  sizes: opt((v) => v === null || parses(500, parseScreenSizes)(v)),
  waitFor: opt(isNullableText(500)),
  notify: opt(isBool),
  envs: opt(
    mapOf(isId, objectOf({ off: opt(isBool), src: opt(isText(2000)), branch: opt(isText(200)) }), 64),
  ),
};
const isDashboardId = (v: unknown) => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(v);
/** A project's id, or null for the app's own (Home's dashboards). */
/** An https address, a bare domain, or `npm:`/`pypi:` and a package name. */
const isSite = (v: unknown) =>
  typeof v === 'string' &&
  v.length >= 3 &&
  v.length <= 300 &&
  (/^https:\/\/[^\s]+$/.test(v) ||
    /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v) ||
    /^(npm|pypi):(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(v));
const isScopeId = (v: unknown) => v === null || isId(v);
const DASHBOARD: Shape = { projectId: opt((v) => v === null || isId(v)), dashboardId: req(isDashboardId) };
/** A path in a space's folder, as the editor reports it: relative, never leaving it. */
const isSpacePath = (v: unknown) =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= 1000 &&
  !v.startsWith('/') &&
  !v.split('/').includes('..');
const isPosition = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
const EDITOR_SELECTION: Shape = {
  startLine: req(isPosition),
  startColumn: req(isPosition),
  endLine: req(isPosition),
  endColumn: req(isPosition),
};
const EDITOR_PROBLEM: Shape = {
  path: req(isSpacePath),
  line: req(isPosition),
  column: req(isPosition),
  severity: req(oneOf('error', 'warning', 'info')),
  message: req(isTextOrEmpty(1000)),
  source: opt(isTextOrEmpty(100)),
  code: opt(isTextOrEmpty(100)),
};

/** The exact input each write takes. Anything else is refused here, before the daemon sees it. */
const WRITE_SHAPES: Record<BridgeWrite, Shape> = {
  'ai.send': {
    spaceId: req(isId),
    text: req(isText()),
    now: opt(isBool),
    attachments: opt(listOf(isAttachmentPath, 20)),
    mentions: opt(listOf(isId, 10)),
  },
  'ai.editMessage': {
    spaceId: req(isId),
    seq: req(isSeq),
    text: req(isText()),
    attachments: opt(listOf(isAttachmentPath, 20)),
    mentions: opt(listOf(isId, 10)),
  },
  'ai.revertAttempt': { spaceId: req(isId), seq: req(isSeq) },
  'ai.undoRevertAttempt': { spaceId: req(isId), seq: req(isSeq) },
  'ai.attach': { spaceId: req(isId), name: req(isText(255)), data: req(isBase64(28_000_000)) },
  'ai.takeOver': { spaceId: req(isId) },
  'ai.handBack': { spaceId: req(isId) },
  'askTabs.open': { spaceId: req(isId) },
  'askTabs.ask': { tabId: req(isId), text: req(isText(20_000)), anyway: opt(isBool) },
  'askTabs.close': { tabId: req(isId) },
  'spaces.message': { toSpaceId: req(isId), text: req(isText(20_000)), fromSpaceId: opt(isId) },
  'ai.sendNow': { spaceId: req(isId), waitingId: req(isId) },
  'ai.cancelWaiting': { spaceId: req(isId), waitingId: req(isId) },
  'ai.stop': { spaceId: req(isId) },
  'ai.setModel': { spaceId: req(isId), model: req(isId), effort: opt(oneOf(...EFFORTS)) },
  'ai.setProvider': { spaceId: req(isId), provider: req(isId) },
  'home.setModel': { model: req(isId), effort: opt(oneOf(...EFFORTS)) },
  'home.setProvider': { provider: req(isId) },
  'projectChat.setModel': { projectId: req(isId), model: req(isId), effort: opt(oneOf(...EFFORTS)) },
  'projectChat.setProvider': { projectId: req(isId), provider: req(isId) },
  'ai.compact': { spaceId: req(isId) },
  'ai.keepHunk': { spaceId: req(isId), hunkId: req(isId) },
  'ai.revertHunk': { spaceId: req(isId), hunkId: req(isId) },
  'spaces.setMode': { spaceId: req(isId), mode: req(oneOf('editor', 'ai')) },
  'spaces.setPriority': { spaceId: req(isId), priority: req(isBool) },
  // Only you change a space's approval level (ADR 0058). Don't ask is confirmed in the window.
  'spaces.setAutonomy': { spaceId: req(isId), autonomy: req(oneOf('light', 'medium', 'full')) },
  'chapters.draftHandover': { spaceId: req(isId) },
  'chapters.start': {
    spaceId: req(isId),
    title: opt(isText(120)),
    handover: req(isText(40_000)),
    carryLastMessages: opt(isBool),
    // New chapter's Carry notes and Carry to-dos: the window always sends them.
    carryNotes: opt(isBool),
    carryTodos: opt(isBool),
    provider: opt(isId),
  },
  'chapters.ask': { chapterId: req(isId), question: req(isText()) },
  'chapters.rename': { chapterId: req(isId), title: req(isTextOrEmpty(80)) },
  'inbox.answer': {
    cardId: req(isId),
    choice: opt((v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 20),
    text: opt(isText(20_000)),
    allow: opt(isBool),
    always: opt(isBool),
  },
  'inbox.dismiss': { cardId: req(isId) },
  'inbox.forgetAlwaysAllowed': { projectId: req(isId), rule: req(isText(300)) },
  'projects.add': {
    repoPath: req(isChosenRepo),
    projects: opt(
      listOf(
        objectOf({ appPath: req(isText(512)), name: req(isText(120)), commands: opt(objectOf(COMMANDS)) }),
        64,
      ),
    ),
    environments: opt(listOf(objectOf({ name: req(isText(60)), baseBranch: req(isText(200)) }), 16)),
    saveInRepo: opt(isBool),
  },
  // A repo from the code host goes into your code folder; the engine picks the path.
  'projects.clone': { repo: req(isText(500)), folderName: opt(isFolderName), folder: opt(isTargetFolder) },
  'projects.stopJob': { jobId: req(isJobId) },
  'projects.createFromStarter': { ...STARTER, folder: opt(isTargetFolder) },
  'projects.adoptFolder': { name: req(isAppName), folder: opt(isTargetFolder) },
  // Creating a repo and pushing: only after the window's confirm.
  'projects.publish': {
    projectId: req(isId),
    repo: req(isText(500)),
    create: opt(objectOf({ private: req(isBool), description: opt(isTextOrEmpty(350)) })),
  },
  'projects.proposeRepoSettings': { projectId: req(isId), answers: req(isSmallObject) },
  'projects.applyRepoChange': { projectId: req(isId), change: req(isSmallObject) },
  // Saved in the repo: only after you saw the files and where they go.
  'repoConfig.seen': { projectId: req(isId) },
  'repoConfig.openForCommit': { projectId: req(isId) },
  'configSpace.add': {
    projectId: req(isId),
    paths: opt(listOf(isStruktPath, 200)),
    confirmed: req((v) => v === true),
  },
  'configSpace.use': { projectId: req(isId), spaceId: req(isId), confirmed: req((v) => v === true) },
  // Dashboards by hand: the daemon checks the whole spec before it writes the file.
  // A project's dashboard files, or Home's app dashboards (projectId null).
  'dashboards.files.save': { projectId: req(isScopeId), spec: req(isDashboardSpec), create: opt(isBool) },
  'dashboards.files.remove': { projectId: req(isScopeId), id: req(isDashboardId) },
  // A copy between a project and Home (null); the daemon remaps its sources.
  'dashboards.files.copy': { from: req(isScopeId), to: req(isScopeId), dashboardId: req(isDashboardId) },
  // Sharing dashboards (ADR 0033). A project's structural change goes in a space; Home's
  // changes go in a draft PR on the repo you connected. Each only after the window's confirm.
  'dashboards.changes.save': {
    projectId: req(isId),
    spec: req(isDashboardSpec),
    spaceId: opt(isId),
    confirmed: req((v) => v === true),
  },
  'dashboards.changes.commit': {
    projectId: req(isId),
    dashboardId: req(isDashboardId),
    confirmed: req((v) => v === true),
  },
  'dashboards.repo.connect': {
    repo: req(isText(500)),
    create: opt(objectOf({ private: req(isBool), description: opt(isTextOrEmpty(350)) })),
    confirmed: req((v) => v === true),
  },
  'dashboards.repo.disconnect': { confirmed: req((v) => v === true) },
  'dashboards.repo.fetch': {},
  'dashboards.repo.share': { dashboardId: req(isDashboardId), confirmed: req((v) => v === true) },
  'dashboards.repo.resolve': {
    dashboardId: req(isDashboardId),
    keep: req((v) => v === 'mine' || v === 'main'),
    confirmed: req((v) => v === true),
  },
  'repoConfig.commit': {
    projectId: req(isId),
    message: req(isText(500)),
    to: opt(oneOf('branch', 'main')),
    branch: opt((v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(v)),
    paths: opt(listOf(isStruktPath, 200)),
    openSpace: opt(isBool),
    confirmed: req((v) => v === true),
  },
  // A path in the repo (the daemon checks it is an image inside it, with no links on the way).
  'projects.useRepoIcon': {
    projectId: req(isId),
    path: req(
      (v) =>
        typeof v === 'string' &&
        v.length > 0 &&
        v.length <= 300 &&
        !v.startsWith('/') &&
        !v.split('/').some((x) => x === '..' || x === ''),
    ),
  },
  'projects.remove': { projectId: req(isId), confirmed: req((v) => v === true) },
  'projects.update': {
    projectId: req(isId),
    name: opt(isText(120)),
    commands: opt(objectOf(COMMANDS)),
    filesToCopy: opt(listOf(isText(512), 64)),
    trackers: opt(
      listOf(
        objectOf({
          integrationId: req(isText(64)),
          keyPrefixes: req(listOf(isText(20), 16)),
          matchWords: req(listOf(isText(60), 64)),
        }),
        8,
      ),
    ),
    statusMap: opt(
      objectOf({
        started: opt(isTextOrEmpty(60)),
        review: opt(isTextOrEmpty(60)),
        merged: opt(isTextOrEmpty(60)),
      }),
    ),
  },
  'environments.add': { projectId: req(isId), ...ENVIRONMENT },
  'environments.update': { environmentId: req(isId), ...partial(ENVIRONMENT) },
  'environments.remove': { environmentId: req(isId) },
  'environments.keep': { environmentId: req(isId) },
  'spaces.create': {
    projectId: req(isId),
    title: req(isText(200)),
    environmentId: opt(isId),
    ticket: opt(isText(40)),
    branch: opt(isText(200)),
    stackedOn: opt(isId),
    fromBranch: opt(isText(200)),
    start: opt(oneOf('start', 'set_up_and_wait', 'blank')),
    brief: opt(isTextOrEmpty(100_000)),
    mode: opt(oneOf('editor', 'ai')),
    autonomy: opt(oneOf('light', 'medium', 'full')),
  },
  'spaces.retry': { spaceId: req(isId) },
  'spaces.openReviewed': { spaceId: req(isId), sha: req(isSha) },
  // Copies the space's missing git hooks folder from the main checkout. Runs nothing.
  'spaces.fixHooks': { spaceId: req(isId) },
  // Your push: the window confirms it first (the Push dialog).
  'spaces.push': { spaceId: req(isId), force: opt(isBool), expectedSha: opt(isSha) },
  'spaces.rename': { spaceId: req(isId), title: req(isText(200)) },
  'spaces.linkTicket': { spaceId: req(isId), ticket: req((v) => v === null || isText(40)(v)) },
  'spaces.archive': { spaceId: req(isId) },
  'spaces.restore': { spaceId: req(isId) },
  'spaces.answerWelcomeBack': { continue: req(isBool) },
  'queue.addBrief': { title: req(isText(200)), projectId: req(isId), ...QUEUE_OPTIONS },
  'queue.attach': { itemId: req(isId), name: req(isText(255)), data: req(isBase64(28_000_000)) },
  'queue.detach': { itemId: req(isId), name: req(isText(255)) },
  'queue.addItem': { workItemId: req(isWorkItem), projectId: opt(isId), ...QUEUE_OPTIONS },
  'queue.update': {
    itemId: req(isId),
    title: opt(isText(200)),
    projectId: opt(isId),
    environmentId: opt((v) => v === null || isId(v)),
    instructions: opt(isTextOrEmpty(100_000)),
    runMode: opt(oneOf('normal', 'fast')),
    decideMode: opt(oneOf('ask', 'auto')),
    autonomy: opt(oneOf('light', 'medium', 'full')),
    startOption: opt(oneOf('start', 'set_up_and_wait')),
    mode: opt(oneOf('editor', 'ai', null)),
    dependsOn: opt(listOf(isDependency, 16)),
  },
  'queue.move': {
    itemId: req(isId),
    toIndex: req((v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000),
  },
  'queue.saveForLater': { itemId: req(isId) },
  'queue.queueAgain': { itemId: req(isId) },
  'queue.remove': { itemId: req(isId) },
  'queue.startNow': { itemId: req(isId) },
  // Scheduled briefs (D34.3): each from your click in Work › Queued › Scheduled.
  'triggers.add': { title: req(isText(200)), projectId: req(isId), ...TRIGGER_FIELDS, enabled: opt(isBool) },
  'triggers.update': {
    triggerId: req(isId),
    title: opt(isText(200)),
    ...TRIGGER_FIELDS,
    enabled: opt(isBool),
  },
  'triggers.remove': { triggerId: req(isId) },
  'triggers.runNow': { triggerId: req(isId) },
  'work.refresh': { provider: opt(isId) },
  'work.moveStatus': { workItemId: req(isWorkItem), statusId: req(isText(200)) },
  // Field changes: only after you confirmed the exact change in Work.
  'work.setPriority': {
    workItemId: req(isWorkItem),
    priority: req(oneOf('urgent', 'high', 'medium', 'low', 'none')),
  },
  'work.setTitle': { workItemId: req(isWorkItem), title: req(isText(250)) },
  'work.setAssignee': {
    workItemId: req(isWorkItem),
    assignee: req((v) => v === null || isText(200)(v)),
  },
  // Create ticket: only after you saw the ticket and where it goes.
  'tickets.create': {
    tracker: req(isText(100)),
    container: opt(isText(200)),
    title: req(isText(250)),
    description: opt(isTextOrEmpty(20_000)),
    labels: opt(listOf(isText(100), 20)),
    spaceId: opt(isId),
    confirmed: req((v) => v === true),
  },
  'work.setProject': { workItemId: req(isWorkItem), projectId: req(isId) },
  'work.start': { workItemId: req(isWorkItem), projectId: opt(isId) },
  'work.startIteration': { workItemId: req(isWorkItem) },
  // The key goes from the window to the daemon, which saves it in the Keychain. Never logged.
  'integrations.connect': {
    providerId: req(isId),
    method: opt(oneOf('api_key', 'cli', 'oauth', 'none')),
    secret: opt((v) => typeof v === 'string' && /^[\x21-\x7e]{8,512}$/.test(v)),
    // The site and email a key belongs to (Jira), kept in the Keychain with it.
    site: opt((v) => typeof v === 'string' && /^[\x21-\x7e]{3,300}$/.test(v)),
    email: opt((v) => typeof v === 'string' && /^[^\s@]{1,128}@[^\s@]{1,125}$/.test(v)),
    clientId: opt((v) => typeof v === 'string' && /^[A-Za-z0-9_.-]{8,128}$/.test(v)),
  },
  'integrations.disconnect': { providerId: req(isId) },
  // Text generators (D24): an address, a model as the endpoint names it, a key for the Keychain.
  'generators.configure': {
    id: req(isGeneratorId),
    baseUrl: opt(isTextOrEmpty(500)),
    model: opt(isTextOrEmpty(200)),
    key: opt((v) => typeof v === 'string' && /^[\x21-\x7e]{8,512}$/.test(v)),
    forgetKey: opt(isBool),
    use: opt(isBool),
  },
  // Turning one on needs confirmed: the window showed what isn't checked first (ADR 0034).
  'integrations.setExperimental': { providerId: opt(isId), on: req(isBool), confirmed: opt(isBool) },
  // A local ACP agent (D26.6): a program you installed. Its key goes to the Keychain, never logged.
  'integrations.addAcpAgent': {
    name: req(isText(60)),
    command: req(isText(1024)),
    args: opt(listOf(isTextOrEmpty(1000), 32)),
    stateDir: req(isText(1024)),
    keyEnv: opt(isEnvName),
    key: opt((v) => isSecretValue(v, 4096)),
    confirmed: opt(isBool),
  },
  'integrations.removeAcpAgent': { id: req(isAcpAgentId) },
  'integrations.checkAcpAgent': { id: req(isAcpAgentId) },
  // Opens Terminal outside the sandbox: confirmed after the window showed the command (D26.5).
  'integrations.acpSignIn': { id: req(isAcpAgentId), methodId: req(isText(200)), confirmed: opt(isBool) },
  // Secrets go from the window to the daemon, which saves them in the Keychain. Never logged.
  'mcp.add': {
    ...MCP_SERVER,
    secrets: opt(mapOf((k) => isEnvName(k) || isHeaderName(k) || isQueryName(k), isMcpSecret, 48)),
    confirmed: req((v) => v === true),
    projectId: opt(isId),
    replaceRepo: opt(isBool),
  },
  // The form's change, after you saw what it will run. New key values go to the Keychain.
  'mcp.update': {
    id: req(isServerId),
    displayName: opt(isText(80)),
    config: req(isServerConfig),
    secrets: opt(mapOf((k) => isEnvName(k) || isHeaderName(k), isMcpSecret, 48)),
    confirmed: req((v) => v === true),
  },
  // Only a path and a name: the daemon reads the value from the env file, never the window.
  'mcp.useEnvSecret': {
    id: req(isServerId),
    name: req((k) => isEnvName(k) || isHeaderName(k)),
    variable: opt(isEnvName),
    projectId: req(isId),
    path: req(isText(500)),
    confirmed: req((v) => v === true),
  },
  'mcp.cancelSignIn': { id: req(isServerId) },
  'mcp.remove': { id: req(isServerId), fromRepo: opt(isBool) },
  // Only after you saw the exact command or URL from the repo's .strukt/mcp.json.
  'mcp.confirmFromRepo': {
    projectId: req(isId),
    key: req(isServerId),
    hash: req((v) => typeof v === 'string' && /^[0-9a-f]{16,128}$/.test(v)),
    secrets: opt(mapOf((k) => isEnvName(k) || isHeaderName(k) || isQueryName(k), isMcpSecret, 48)),
    confirmed: req((v) => v === true),
  },
  'mcp.setForProject': { id: req(isServerId), projectId: req(isId), enabled: req(isBool) },
  'mcp.signIn': { id: req(isServerId) },
  'mcp.finishSignIn': { id: req(isServerId), url: req(isText(4000)) },
  'mcp.setEnabled': { id: req(isServerId), enabled: req(isBool) },
  'mcp.setSecret': {
    id: req(isServerId),
    name: req((k) => isEnvName(k) || isHeaderName(k)),
    value: req(isMcpSecret),
  },
  'mcp.addSecret': {
    id: req(isServerId),
    name: req((k) => isEnvName(k) || isHeaderName(k)),
    value: req(isText(4000)),
    prefix: opt((v) => typeof v === 'string' && v.length <= 20),
  },
  'mcp.check': { id: req(isServerId) },
  'mcp.propose': { id: req(isServerId), category: req(oneOf(...MCP_CATEGORIES)) },
  'mcp.autoMap': { id: req(isServerId) },
  'mcp.confirmMapping': {
    id: req(isServerId),
    mapping: req(
      objectOf({
        category: req(oneOf(...MCP_CATEGORIES)),
        actions: req(
          mapOf(
            (k) => /^[A-Za-z]{1,60}$/.test(k),
            objectOf({
              tool: req(isText(200)),
              args: opt(mapOf((k) => k.length > 0 && k.length <= 100, isTextOrEmpty(2000), 32)),
            }),
            16,
          ),
        ),
      }),
    ),
    confirmed: req((v) => v === true),
  },
  'mcp.setCategory': { id: req(isServerId), category: req(oneOf(...MCP_CATEGORIES)) },
  'mcp.dismiss': { key: req(isText(1100)), dismissed: opt(isBool) },
  'mcp.lookupOfficial': {
    service: req(isText(80)),
    domain: req(isText(253)),
    confirmed: req((v) => v === true),
  },
  // Installing is an external action: the window shows the preview first and sends confirmed.
  'skills.install': {
    source: req(isSkillSource),
    skill: req(isSkillName),
    scope: req(isSkillScope),
    confirmed: req((v) => v === true),
  },
  'skills.remove': { skill: req(isSkillName), scope: req(isSkillScope) },
  'skills.update': { scope: req(isSkillScope) },
  'skills.hideSuggestion': { query: req(isText(100)), projectId: req(isId), hidden: req(isBool) },
  'features.set': { id: req(oneOf(...FEATURE_IDS)), on: req(isBool) },
  'governor.setSlots': {
    mode: opt(oneOf('auto', 'fixed')),
    ceiling: opt(isSlotCount),
    fixed: opt(isSlotCount),
    paused: opt(isBool),
  },
  // Turning it off asks first in the window (Settings › Memory).
  'governor.setPacing': { on: req(isBool) },
  'workflows.setForSpace': { spaceId: req(isId), workflowId: req(isId) },
  'workflows.check': { spaceId: req(isId) },
  'workflows.advance': { spaceId: req(isId) },
  'workflows.approve': { spaceId: req(isId), requirement: req(oneOf('one_commit')) },
  'checks.run': { spaceId: req(isId) },
  'checks.stop': { runId: req(isId) },
  'reviews.run': { spaceId: req(isId), full: opt(isBool) },
  'reviews.dismiss': { reviewId: req(isId), findingId: req(isFindingId) },
  'reviews.send': { spaceId: req(isId), findingIds: opt(listOf(isFindingId, 50)) },
  // Opening a PR is an external action: the window confirms it first (the Open a draft PR dialog).
  'prs.open': {
    spaceId: req(isId),
    title: req(isText(256)),
    body: req(isTextOrEmpty(60_000)),
    runChecks: opt(isBool),
    base: opt(isBranch),
  },
  'prs.update': { spaceId: req(isId), title: opt(isText(256)), body: opt(isTextOrEmpty(60_000)) },
  'prs.squash': { spaceId: req(isId), message: opt(isText(10_000)) },
  'prs.refresh': { spaceId: req(isId) },
  'prs.updateBranch': { spaceId: req(isId) },
  'prs.retarget': { spaceId: req(isId) },
  'prs.rerequestReview': { spaceId: req(isId) },
  // Only from your click on Mark ready, after a confirm.
  'prs.markReady': { spaceId: req(isId) },
  // Only from your click on Start a new PR, after a confirm.
  'prs.newIteration': { spaceId: req(isId), note: opt(isTextOrEmpty(4000)) },
  'prs.sendIssue': {
    spaceId: req(isId),
    kind: req(oneOf('checks', 'conflicts', 'changes_requested', 'comments')),
  },
  // Only the settings a window has controls for, each with its own kind of value.
  'settings.setPr': {
    key: req((v) => typeof v === 'string' && Object.hasOwn(WINDOW_SETTINGS, v)),
    value: req((v) => v !== undefined),
    projectId: opt(isId),
  },
  'verify.run': { spaceId: req(isId) },
  // An external action: only after the confirm dialog or card.
  'verify.uploadEvidence': { spaceId: req(isId) },
  'verify.stop': { spaceId: req(isId) },
  // Only from your click, after a confirm dialog.
  'verify.confirm': { spaceId: req(isId), requirement: req(oneOf('preview', 'visual_match')) },
  // Downloads the checks browser after you confirm. No input.
  'verify.installBrowser': {},
  'references.add': { projectId: req(isId), kind: req(oneOf('repo', 'site')), ...REFERENCE },
  'references.update': { referenceId: req(isId), ...partial(REFERENCE) },
  'references.remove': { referenceId: req(isId) },
  'references.fetch': { referenceId: req(isId) },
  // The space on screen; the main process adds whether you are at the Mac.
  'presence.beat': { spaceId: opt((v) => v === null || isId(v)) },
  // Measures disk use again now. No input.
  'activity.measureDisk': {},
  // Numbers and fixed names only (the daemon's zod input checks each field again).
  'diagnostics.report': {
    longTasks: req(isSmallObject),
    frames: req(isSmallObject),
    dom: req(isSmallObject),
    heap: opt(isSmallObject),
    listeners: opt((v) => Number.isSafeInteger(v)),
    switches: req(listOf(isSmallObject, 10)),
    ipc: req(listOf(isSmallObject, 300)),
    processes: opt(listOf(isSmallObject, 20)),
  },
  // Travel mode (D16). Low-bandwidth, Send and Discard are only ever your click.
  'travel.check': { wait: opt(isBool) },
  'travel.setLowBandwidth': { on: req(isBool) },
  'travel.dismissSuggestion': {},
  'travel.prepare': {},
  'travel.catchUp': {},
  'travel.setSetting': {
    key: req(oneOf('travel.suggest', 'memory.keepAwake', 'memory.keepAwakeThroughLimit')),
    value: req(isBool),
  },
  // Today (ADR 0078).
  'today.approve': { date: opt(isDay) },
  'today.change': {
    entryId: req(isRef(700)),
    at: opt(isEpoch),
    minutes: opt(isMinutes(5, 480)),
    remove: opt(isBool),
  },
  'today.snooze': { key: req(isRef(600)), until: opt(isEpoch), minutes: opt(isMinutes(5, 7 * 24 * 60)) },
  'today.dismiss': { key: req(isRef(600)) },
  'today.pick': { ref: req((v: unknown) => v === null || isRef(600)(v)) },
  // The address is a secret: it goes to the engine's Keychain and never comes back.
  'calendar.add': {
    name: req(isText(80)),
    address: req((v: unknown) => isSecretValue(v, 4096)),
    me: opt(listOf(isEmail, 5)),
  },
  'calendar.addMac': { calendars: opt(listOf(isRef(200), 100)) },
  'calendar.remove': { id: req(isId) },
  'calendar.sync': {},
  'meetings.link': { uid: req(isRef(700)), ref: req(isRef(600)), remove: opt(isBool) },
  'meetings.notes': { uid: req(isRef(700)), text: req(isTextOrEmpty(50_000)) },
  'meetings.createTicket': {
    uid: req(isRef(700)),
    draftId: req(isId),
    title: opt(isText(200)),
    projectId: opt(isId),
  },
  'focus.start': { minutes: opt(isMinutes(5, 240)) },
  'focus.stop': {},
  'people.sync': {},
  'people.markRead': { ids: req(listOf(isRef(300), 200)) },
  'people.reply': { messageId: req(isRef(300)), text: opt(isText(4000)), draft: opt(isBool) },
  'day.end': {
    spaces: opt(
      listOf(objectOf({ spaceId: req(isId), action: req(oneOf('keep', 'pause', 'archive')) }), 200),
    ),
    next: opt((v: unknown) => v === null || isRef(600)(v)),
  },
  // Each Send follows its own confirmation in the window.
  'outbox.send': { id: req(isId), again: opt(isBool) },
  'outbox.discard': { id: req(isId) },
  'limits.carryOn': { provider: req(isId) },
  // Code Review (D11). Posting and approving are only ever your confirmed click.
  'codeReview.sync': { provider: opt(isId) },
  'codeReview.addByLink': { url: req(isPrLink) },
  'codeReview.hide': { codeReviewId: req(isId) },
  'codeReview.unhide': { codeReviewId: req(isId) },
  'codeReview.checkout': { codeReviewId: req(isId) },
  'codeReview.removeCheckout': { codeReviewId: req(isId) },
  'codeReview.review': { codeReviewId: req(isId) },
  'codeReview.preReview': { codeReviewId: req(isId) },
  'codeReview.markViewed': { codeReviewId: req(isId), path: req(isPrPath), viewed: req(isBool) },
  'codeReview.saveDraft': {
    codeReviewId: req(isId),
    event: opt(isVerdict),
    body: opt(isTextOrEmpty(60_000)),
  },
  'codeReview.addComment': {
    codeReviewId: req(isId),
    path: req(isPrPath),
    line: req((v) => isLine(v) && (v as number) >= 1),
    side: opt(oneOf('old', 'new')),
    body: req(isText(20_000)),
  },
  'codeReview.updateComment': {
    codeReviewId: req(isId),
    commentId: req(isId),
    body: opt(isText(20_000)),
    include: opt(isBool),
  },
  'codeReview.removeComment': { codeReviewId: req(isId), commentId: req(isId) },
  'codeReview.ask': {
    codeReviewId: req(isId),
    text: req(isText(20_000)),
    quote: opt(
      objectOf({ path: req(isPrPath), from: req(isLine), to: req(isLine), text: req(isTextOrEmpty(40_000)) }),
    ),
    anyway: opt(isBool),
  },
  'codeReview.allowTests': { codeReviewId: req(isId), allow: req(isBool) },
  // External: the window shows the Post review dialog first and sends confirmed.
  'codeReview.post': { codeReviewId: req(isId), event: req(isVerdict), confirmed: req((v) => v === true) },
  'codeReview.attachImage': {
    codeReviewId: req(isId),
    name: req((v) => typeof v === 'string' && /^[^/\\\0]{1,200}$/.test(v)),
    contentType: req(oneOf('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
    data: req((v) => typeof v === 'string' && /^[A-Za-z0-9+/=]{4,14000000}$/.test(v)),
  },
  'settings.setReview': {
    key: req((v) => typeof v === 'string' && Object.hasOwn(REVIEW_SETTINGS, v)),
    value: req((v) => v !== undefined),
  },
  // Home (D12). Confirming a card runs what it shows; the window sends it only from your click.
  'home.send': { text: req(isText(20_000)) },
  'home.stop': {},
  'home.confirm': {
    actionId: req(isId),
    start: opt(oneOf('start', 'set_up_and_wait', 'queue')),
    edits: opt(
      objectOf({
        title: opt(isText(200)),
        projectId: opt(isId),
        stackedOn: opt((v) => v === null || isId(v)),
        brief: opt(isText(100_000)),
        autonomy: opt(oneOf('light', 'medium', 'full')),
      }),
    ),
    // Add server and secret cards: values go straight to the Keychain.
    secrets: opt(mapOf((k) => isEnvName(k) || isHeaderName(k) || isQueryName(k), isMcpSecret, 48)),
    choice: opt(listOf(isText(64), 8)),
    // An approval card's Always allow (R3-99c).
    always: opt(isBool),
    ...SETUP_CARD_CONFIRM,
  },
  'home.decline': { actionId: req(isId) },
  'spaces.spinOff': { spaceId: req(isId), title: req(isText(200)), handover: req(isText(40_000)) },
  'home.draftHandover': {},
  'home.newChapter': {
    title: opt(isTextOrEmpty(120)),
    handover: opt(isText(40_000)),
    carryTodos: opt(isBool),
    carryLastMessages: opt(isBool),
  },
  'home.remember': {
    group: req(MEMORY_GROUP),
    text: req(isText(2000)),
    projectId: opt((v) => v === null || isId(v)),
  },
  'home.editMemory': { memoryId: req(isId), text: opt(isText(2000)), group: opt(MEMORY_GROUP) },
  'home.forget': { memoryId: req(isId) },
  'home.brief': {},
  // A project's chat (D18.4): Home's cards, scoped to one project.
  'projectChat.send': { projectId: req(isId), text: req(isText(20_000)) },
  'projectChat.explore': { projectId: req(isId), server: req(isText(200)) },
  // "Build with AI" (D18.7): a dashboard conversation from a server, or about one dashboard.
  'projectChat.dashboard': { projectId: req(isId), server: opt(isText(200)), dashboardId: opt(isId) },
  'home.dashboard': { server: opt(isText(200)), dashboardId: opt(isId) },
  'projectChat.stop': { projectId: req(isId) },
  'projectChat.confirm': {
    projectId: req(isId),
    actionId: req(isId),
    start: opt(oneOf('start', 'set_up_and_wait', 'queue')),
    edits: opt(
      objectOf({
        title: opt(isText(200)),
        projectId: opt(isId),
        stackedOn: opt((v) => v === null || isId(v)),
        brief: opt(isText(100_000)),
      }),
    ),
    // Add server and secret cards: values go straight to the Keychain.
    secrets: opt(mapOf((k) => isEnvName(k) || isHeaderName(k) || isQueryName(k), isMcpSecret, 48)),
    choice: opt(listOf(isText(64), 8)),
    always: opt(isBool),
    ...SETUP_CARD_CONFIRM,
  },
  'projectChat.decline': { projectId: req(isId), actionId: req(isId) },
  // The dashboard builder (D18.7): a chat per dashboard in the Dashboards tab (no dashboardId is
  // the one for a new dashboard); no projectId is Home's.
  'dashboardChat.start': { projectId: opt(isId), server: opt(isText(200)), dashboardId: opt(isId) },
  'dashboardChat.send': { projectId: opt(isId), dashboardId: opt(isId), text: req(isText(20_000)) },
  'dashboardChat.stop': { projectId: opt(isId), dashboardId: opt(isId) },
  'dashboardChat.clear': { projectId: opt(isId), dashboardId: opt(isId) },
  'dashboardChat.confirm': {
    projectId: opt(isId),
    dashboardId: opt(isId),
    actionId: req(isId),
    start: opt(oneOf('start', 'set_up_and_wait', 'queue')),
    edits: opt(
      objectOf({
        title: opt(isText(200)),
        projectId: opt(isId),
        stackedOn: opt((v) => v === null || isId(v)),
        brief: opt(isText(100_000)),
      }),
    ),
    secrets: opt(mapOf((k) => isEnvName(k) || isHeaderName(k) || isQueryName(k), isMcpSecret, 48)),
    choice: opt(listOf(isText(64), 8)),
    always: opt(isBool),
    ...SETUP_CARD_CONFIRM,
  },
  'dashboardChat.decline': { projectId: opt(isId), dashboardId: opt(isId), actionId: req(isId) },
  'dashboardChat.setModel': {
    projectId: opt(isId),
    dashboardId: opt(isId),
    model: req(isId),
    effort: opt(oneOf(...EFFORTS)),
  },
  'dashboardChat.setProvider': { projectId: opt(isId), dashboardId: opt(isId), provider: req(isId) },
  'projectChat.newChapter': {
    projectId: req(isId),
    title: opt(isTextOrEmpty(120)),
    handover: opt(isText(40_000)),
    carryTodos: opt(isBool),
    carryLastMessages: opt(isBool),
  },
  'settings.setHome': {
    key: req((v) => typeof v === 'string' && Object.hasOwn(HOME_SETTINGS, v)),
    value: req((v) => v !== undefined),
  },
  // Keeps the editor server from its idle stop while an editor is open. No input.
  'editor.touch': {},
  // Starts the editor server ahead of the first editor. No input.
  'editor.warm': {},
  // The theme for the app and every editor: an installed one, or one installed from Open VSX.
  'editor.setTheme': { name: req(isText(200)), from: opt(oneOf('vscode')) },
  'editor.installTheme': {
    id: req((v) => typeof v === 'string' && EXTENSION_ID.test(v)),
    use: opt(isText(200)),
    from: opt(oneOf('vscode')),
  },
  'editor.dismissThemeOffer': {},
  'editor.import': {
    settings: opt(isBool),
    keybindings: opt(isBool),
    snippets: opt(isBool),
    extensions: opt(listOf((v) => typeof v === 'string' && EXTENSION_ID.test(v), 500)),
  },
  // A space's terminals that use too much memory, stopped after you confirm (ADR 0053).
  'editor.stopTerminals': { spaceId: req(isId) },
  'terminals.open': {
    spaceId: req(isId),
    cols: opt(isTermCols),
    rows: opt(isTermRows),
    command: opt((v) => Array.isArray(v) && v.length >= 1 && v.length <= 64 && v.every(isText(4096))),
    title: opt(isText(80)),
  },
  'terminals.write': { spaceId: req(isId), id: req(isId), data: req(isText(65_536)) },
  'terminals.resize': { spaceId: req(isId), id: req(isId), cols: req(isTermCols), rows: req(isTermRows) },
  'terminals.close': { spaceId: req(isId), id: req(isId) },
  // What a space's editor shows, for its agent's editor_context tool.
  'editor.reportContext': {
    spaceId: req(isId),
    openFiles: req(listOf(isSpacePath, 40)),
    active: req(
      (v) =>
        v === null ||
        objectOf({
          path: req(isSpacePath),
          selection: req(objectOf(EDITOR_SELECTION)),
          selectedText: req(isTextOrEmpty(4000)),
        })(v),
    ),
    problems: req(listOf(objectOf(EDITOR_PROBLEM), 200)),
  },
  // The editor's Run tab: the project's own run command, in one of your spaces.
  'run.start': { spaceId: req(isId) },
  'run.stop': { spaceId: req(isId) },
  'run.restart': { spaceId: req(isId) },
  // Setup (D17.1): the key goes to the Keychain through the daemon, after Anthropic accepts it.
  'setup.saveAiKey': {
    key: req((v) => typeof v === 'string' && /^\S{20,300}$/.test(v.trim())),
  },
  'setup.finish': {},
  'setup.useClaudeCli': {},
  // Another Claude account's Connect Claude names it (D22.3); left out, the main one.
  'setup.connectClaude': { account: opt(isAccountId) },
  'setup.claudeConnectCode': {
    code: req((v) => typeof v === 'string' && v.trim().length >= 4 && v.length <= 2000),
    account: opt(isAccountId),
  },
  'setup.saveClaudeToken': {
    token: req((v) => typeof v === 'string' && v.trim().length >= 20 && v.length <= 4000),
    account: opt(isAccountId),
  },
  'setup.cancelConnectClaude': { account: opt(isAccountId) },
  'claudeAccounts.add': { name: req(isText(40)), auth: req(oneOf('api_key', 'claude_cli')) },
  'claudeAccounts.saveKey': {
    id: req(isAccountId),
    key: req((v) => typeof v === 'string' && /^\S{20,300}$/.test(v.trim())),
  },
  'claudeAccounts.remove': { id: req(isAccountId) },
  'setup.disconnectClaude': {},
  // Only stops looking in a folder: nothing in it changes.
  'setup.removeProjectFolder': { folder: req(isText(1024)) },
  // Settings (D17.2): any setting Settings shows, at the app, a project or a space.
  'settings.set': { key: req(isCatalogKey), value: req(isPlainValue), scope: opt(isScope) },
  'settings.unset': { key: req(isCatalogKey), scope: req(isScope) },
  'settings.promote': {
    key: req(isCatalogKey),
    from: req((v) => isScope(v) && (v as { scope: string }).scope !== 'global'),
    to: req(oneOf('project', 'app')),
  },
  // Only from your click, after the preview of each difference.
  'settings.import': { text: req(isSettingsFile) },
  'settings.reset': { confirm: req((v) => v === true) },
  // Only after you saw each server's exact command in the preview.
  'mcp.importFound': { picks: req(listOf(MCP_IMPORT_PICK, 50)), confirmed: req((v) => v === true) },
  'workflows.save': { workflowId: opt(isId), projectId: opt(isId), yaml: req(isText(50_000)) },
  'workflows.remove': { workflowId: req(isId), projectId: opt(isId) },
  // From your click on a removed workflow's card, after the editor showed it.
  'workflows.recreate': { cardId: req(isId), yaml: opt(isText(50_000)) },
  'engine.resume': {},
  // A change you made in an editor's settings or keybindings, kept for every space.
  'editor.saveUserData': {
    file: req(oneOf('settings', 'keybindings')),
    content: req(isTextOrEmpty(1_000_000)),
    // Changed in this space's editor: kept for the space only (ADR 0012).
    spaceId: opt(isId),
  },
  // Layered editor settings: one value at the app, a project or a space, or moved up.
  'editor.setLayer': { key: req(isEditorKey), value: opt(isJsonValue), level: req(isEditorLevel) },
  'editor.dismissOffSuggestion': { projectId: req(isId) },
  'editor.promote': {
    key: req(isEditorKey),
    from: req((v) => isScope(v) && (v as { scope: string }).scope !== 'global'),
    to: req(oneOf('project', 'app')),
  },
  // A snippet file you made, changed or deleted (null) in an editor, kept for every space.
  // Dashboards: a project's (or the app's, projectId null) dashboard by id.
  'dashboards.refresh': DASHBOARD,
  'dashboards.approve': DASHBOARD,
  // Your own range or filter in the dashboard's header, kept on this Mac.
  'dashboards.setView': { ...DASHBOARD, vars: req(isSmallObject) },
  'dashboards.allowUnmarked': {
    ...DASHBOARD,
    sourceId: req(isDashboardId),
    hash: req((v) => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)),
  },
  // Test this source: one read-only call, nothing saved; the daemon checks the source.
  'dashboards.test': {
    projectId: opt((v) => v === null || isId(v)),
    source: req(isSmallObject),
    vars: opt(isSmallObject),
  },
  'editor.saveSnippet': {
    name: req((v) => typeof v === 'string' && SNIPPET_FILE.test(v)),
    content: req((v) => v === null || isTextOrEmpty(1_000_000)(v)),
  },
};

/**
 * Reads whose input is checked here too: `null` means they take none. The rest are checked by
 * the daemon only (they read, and their inputs are ids and filters).
 */
const QUERY_SHAPES: Partial<Record<BridgeQuery, Shape | null>> = {
  'editor.theme': null,
  'today.view': null,
  'today.brief': null,
  'today.items': null,
  'today.plan': null,
  'calendar.list': null,
  'calendar.events': { date: opt(isDay) },
  'meetings.context': { uid: req(isRef(700)) },
  'meetings.draft': {
    uid: req(isRef(700)),
    draftId: req(isId),
    title: opt(isText(200)),
    projectId: opt(isId),
  },
  'standup.draft': { format: opt(oneOf('plain', 'markdown', 'chat')) },
  'focus.status': null,
  'people.list': null,
  'day.sheet': null,
  'editor.searchThemes': { query: opt(isTextOrEmpty(100)) },
  'repoConfig.status': { projectId: req(isId) },
  'spaces.listening': { spaceId: req(isId) },
  'spaces.sealedChanges': { spaceId: req(isId) },
  'triggers.list': { projectId: opt(isId) },
  'configSpace.status': { projectId: req(isId) },
  'dashboards.files.list': { projectId: req(isScopeId) },
  'dashboards.changes.list': { projectId: req(isId) },
  'dashboards.repo.status': null,
  'outside.callers': { limit: opt((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 50) },
  'repoConfig.diff': { projectId: req(isId), path: req(isStruktPath) },
  'repoConfig.file': { projectId: req(isId), path: req(isStruktPath) },
  'setup.state': null,
  'setup.requirements': null,
  'setup.claudeCli': null,
  'setup.claudeConnection': { account: opt(isAccountId) },
  'claudeAccounts.list': null,
  'settings.explain': { projectId: opt(isId), spaceId: opt(isId) },
  'settings.export': null,
  'settings.importPreview': { text: req(isSettingsFile) },
  'mcp.importScan': null,
  'workflows.get': { workflowId: req(isId), projectId: opt(isId) },
  'workflows.validate': { yaml: req(isText(50_000)) },
  'editor.layers': { projectId: opt(isId), spaceId: opt(isId) },
  'editor.fit': { projectId: req(isId) },
  'editor.userData': { spaceId: req(isId) },
  'home.timeline': { chapterId: opt(isId), after: opt(isCount) },
  'home.models': null,
  'ai.providers': null,
  'generators.list': null,
  'generators.models': { id: req(isGeneratorId) },
  'home.overview': null,
  'home.memory': null,
  'home.needsYou': null,
  'projectChat.timeline': { projectId: req(isId), chapterId: opt(isId), after: opt(isCount) },
  'dashboardChat.timeline': { projectId: opt(isId), dashboardId: opt(isId), after: opt(isCount) },
  'dashboardChat.models': { projectId: opt(isId), dashboardId: opt(isId) },
  'projectChat.models': { projectId: req(isId) },
  'mcp.list': null,
  'integrations.signInLink': { providerId: req(isId) },
  'mcp.preview': { ...MCP_SERVER, projectId: opt(isId), repository: opt(isText(500)) },
  'mcp.config': { id: req(isServerId) },
  'mcp.envLookup': { id: req(isServerId), projectId: opt(isId), names: opt(listOf(isEnvName, 10)) },
  'mcp.tools': { id: req(isServerId) },
  'mcp.profile': { id: req(isServerId) },
  'mcp.discover': { id: req(isServerId), projectId: opt(isId) },
  'mcp.resources': { id: req(isServerId) },
  'mcp.signInLink': { id: req(isServerId) },
  // A service's website, remote address or package, for its icon in Discover.
  'mcp.siteIcon': { site: req(isSite) },
  'mcp.forProject': { projectId: req(isId) },
  'mcp.projectRecommendations': { projectId: req(isId), includeHidden: opt(isBool) },
  'mcp.suggestions': null,
  'mcp.search': {
    query: opt(isTextOrEmpty(100)),
    cursor: opt(isText(400)),
    limit: opt((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 50),
  },
  'mcp.recommendations': null,
  'mcp.officialLookups': null,
  'skills.find': { query: req(isText(100)), projectId: opt(isId) },
  'skills.preview': { source: req(isSkillSource), skill: req(isSkillName) },
  'skills.installed': null,
  'skills.updates': null,
  'skills.suggestions': { projectId: opt(isId) },
  'governor.status': null,
  'governor.processes': null,
  'governor.timeline': { window: req(oneOf('15m', '1h', '6h', '24h')) },
  'activity.flow': null,
  'verify.state': { spaceId: req(isId) },
  'verify.image': {
    runId: req(isId),
    shot: req((v) => v === 'gif' || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 500)),
  },
  'verify.browser': null,
  'references.list': { projectId: req(isId) },
  'activity.usage': { period: opt(oneOf('today', 'week', 'month')), account: opt(isBool) },
  'projects.overview': { projectId: req(isId), period: opt(oneOf('week', 'month')) },
  'projects.branches': { projectId: req(isId) },
  'projects.prBranch': { projectId: req(isId), pr: req(isText(500)) },
  'projects.hostRepos': null,
  'projects.findRepo': { repo: req(isText(500)) },
  'projects.job': { jobId: req(isJobId) },
  'projects.starters': { query: opt(isTextOrEmpty(100)) },
  'projects.starterCommand': STARTER,
  'projects.repoOwners': null,
  'activity.time': { day: opt(isCount) },
  'activity.timeRange': { days: opt(oneOf(7, 30)) },
  'activity.disk': null,
  'diagnostics.status': null,
  'diagnostics.export': {
    since: opt(isText(40)),
    until: opt(isText(40)),
    summaryOnly: opt(isBool),
  },
  'travel.status': null,
  'travel.lastPrepare': null,
  'limits.list': null,
  'budgets.status': { projectId: opt(isId) },
  'outbox.list': { spaceId: opt(isId), sent: opt(isBool) },
  'activity.logs': {
    level: opt(oneOf('debug', 'info', 'warn', 'error')),
    text: opt(isTextOrEmpty(200)),
    limit: opt((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 1000),
  },
  'activity.runs': {
    spaceId: opt(isId),
    days: opt((v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 90),
  },
  'dashboards.list': { projectId: opt((v) => v === null || isId(v)) },
  'dashboards.get': DASHBOARD,
  'codeReview.list': { hidden: opt(isBool) },
  'codeReview.get': { codeReviewId: req(isId) },
  'codeReview.reports': { codeReviewId: req(isId) },
  'codeReview.files': { codeReviewId: req(isId) },
  'codeReview.fileDiff': { codeReviewId: req(isId), path: req(isPrPath) },
  'codeReview.threads': { codeReviewId: req(isId) },
  'codeReview.messages': { codeReviewId: req(isId) },
  'activity.calls': {
    spaceId: opt(isId),
    since: opt(isCount),
    limit: opt(isCount),
    outcome: opt(oneOf('running', 'ok', 'error', 'interrupted')),
  },
};

/** A field of a bridge shape as the drift test reads it: whether it may be left out, and its values. */
export interface BridgeField {
  optional: boolean;
  /** For a field that takes one of a fixed set of values. */
  values?: readonly unknown[];
}

/**
 * The fields the bridge accepts for a procedure: `{}` for none, `null` for a read the bridge
 * leaves to the daemon. For the test that holds the bridge to each procedure's zod input.
 */
export function bridgeShape(kind: 'query' | 'write', path: string): Record<string, BridgeField> | null {
  const shape =
    kind === 'write' ? WRITE_SHAPES[path as BridgeWrite] : (QUERY_SHAPES[path as BridgeQuery] ?? null);
  if (!shape) return kind === 'query' && (QUERY_SHAPES as Record<string, unknown>)[path] === null ? {} : null;
  return Object.fromEntries(
    Object.entries(shape).map(([k, c]) => {
      const values = (c.ok as { values?: unknown[] }).values;
      return [k, { optional: Boolean(c.optional), ...(values ? { values } : {}) }];
    }),
  );
}

/** Checks a read's input when it has a shape. Returns what to send, or throws. */
export function checkQueryInput(path: BridgeQuery, input: unknown): unknown {
  if (!(path in QUERY_SHAPES)) return input;
  const shape = QUERY_SHAPES[path];
  try {
    if (shape === null) {
      // A read that takes no input: nothing, or an empty object, which the window often sends.
      const empty =
        input === undefined ||
        input === null ||
        (typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0);
      if (!empty) throw new Error('takes no input');
      return undefined;
    }
    return copyShape(shape!, input);
  } catch {
    throw new Error(`That input is not valid for ${path}.`);
  }
}

/** Copies `input` field by field when it matches `shape` exactly; throws otherwise. */
function copyShape(shape: Shape, input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('not an object');
  const given = input as Record<string, unknown>;
  if (Object.keys(given).some((k) => !Object.hasOwn(shape, k))) throw new Error('unknown field');
  const out: Record<string, unknown> = {};
  for (const [key, check] of Object.entries(shape)) {
    const v = given[key];
    if (v === undefined) {
      if (!check.optional) throw new Error(`missing ${key}`);
      continue;
    }
    if (!check.ok(v)) throw new Error(`bad ${key}`);
    out[key] = v;
  }
  return out;
}

/** Checks a write's input against its shape. Returns a plain copy, or throws. */
export function checkWriteInput(path: BridgeWrite, input: unknown): Record<string, unknown> {
  if (input === undefined && Object.keys(WRITE_SHAPES[path]).length === 0) return {};
  try {
    const out = copyShape(WRITE_SHAPES[path], input);
    if (path === 'settings.setPr' && !WINDOW_SETTINGS[out.key as string]!(out.value))
      throw new Error('bad value');
    if (path === 'settings.setHome' && !HOME_SETTINGS[out.key as string]!(out.value))
      throw new Error('That value does not fit this Home setting.');
    if (path === 'settings.setReview' && !REVIEW_SETTINGS[out.key as string]!(out.value))
      throw new Error('bad value');
    return out;
  } catch {
    throw new Error(`That input is not valid for ${path}.`);
  }
}

/**
 * Looks at a folder you picked in the folder dialog and remembers it, so the window may add it.
 * The path comes from the dialog in the main process, never from the window.
 */
/** Code folders you picked in setup's folder dialog: repos found in them may be looked at. */
const chosenFolders = new Set<string>();
const foundRepos = new Set<string>();

/** Lists the repos in a code folder you picked, and remembers them for `inspectFoundRepo`. */
export async function findReposIn(
  folder: string,
): Promise<{ folder: string; repos: { name: string; path: string }[] }> {
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  const found = (await client.api.setup.findRepos.mutate({ folder })) as {
    folder: string;
    repos: { name: string; path: string }[];
  };
  chosenFolders.add(found.folder);
  rememberTargetFolder(found.folder);
  for (const r of found.repos) foundRepos.add(r.path);
  return found;
}

/** Adds a folder you picked to the ones Strukt looks for projects in, and remembers its repos. */
export async function addProjectFolderIn(
  folder: string,
): Promise<{ folder: string; repos: { name: string; path: string }[] }> {
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  const found = (await client.api.setup.addProjectFolder.mutate({ folder })) as {
    folder: string;
    repos: { name: string; path: string }[];
  };
  chosenFolders.add(found.folder);
  rememberTargetFolder(found.folder);
  for (const r of found.repos) foundRepos.add(r.path);
  return found;
}

export interface CodeRepo {
  name: string;
  path: string;
  /** The project folder it was found in (or the folder beside a project). */
  folder: string;
  /** Projects already added from it. */
  projects: number;
}

/**
 * The repos in the code folder you chose in setup (the engine keeps it), for Add a project; they
 * may then be looked at like the ones setup found.
 */
export async function codeFolderRepos(): Promise<{
  folder: string;
  folders: string[];
  repos: CodeRepo[];
} | null> {
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  const found = (await client.api.setup.codeRepos.query()) as {
    folder: string;
    folders: string[];
    repos: CodeRepo[];
  };
  if (!found.folders.length && !found.repos.length) return null;
  for (const f of found.folders) rememberTargetFolder(f);
  for (const r of found.repos) foundRepos.add(r.path);
  return found;
}

/** Looks at a repo found in a code folder you chose; any other path is refused. */
export async function inspectFoundRepo(path: unknown): Promise<unknown> {
  if (typeof path !== 'string' || !foundRepos.has(path)) throw new Error('Pick that repo first.');
  return inspectChosenRepo(path);
}

/** Sets a project's logo from an image picked in the main process's file dialog (or resets it). */
export async function setProjectLogo(projectId: string, file: string | null): Promise<unknown> {
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  return client.api.projects.setLogo.mutate({ projectId, file });
}

/**
 * Whether work is running now, for the quit question (D17.5): spaces setting up or working,
 * running turns and queued starts. Spaces only waiting for you don't count.
 */
export async function hasRunningWork(): Promise<boolean> {
  if (!client || status !== 'connected') return false;
  const health = (await client.api.health.query()) as { runningWork: boolean };
  return health.runningWork;
}

/** Quitting with "Pause everything": the queue pauses and running turns are interrupted. */
export async function pauseEverything(): Promise<void> {
  if (!client || status !== 'connected') return;
  await client.api.engine.pauseAll.mutate();
}

export async function inspectChosenRepo(folder: string): Promise<unknown> {
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  const found = (await client.api.projects.inspect.query({ path: folder })) as { root: string };
  rememberChosenRepo(found.root);
  return found;
}

type PresenceSource = () => { idleMs: number; focused: boolean };
let presenceSource: PresenceSource = () => ({ idleMs: 0, focused: true });
let presenceSpace: string | null = null;

/** Where presence comes from: the system's idle time and whether a Strukt window has focus. */
export const setPresenceSource = (source: PresenceSource): void => void (presenceSource = source);

/**
 * Tells the daemon you are at the Mac (or not) and which space is on screen. The main process
 * calls it on a timer; the window's own beat only says which space it shows.
 */
export async function reportPresence(): Promise<unknown> {
  if (!client || status !== 'connected') return null;
  return watched(client.api.presence.beat.mutate({ ...presenceSource(), spaceId: presenceSpace }));
}

/**
 * Tells the engine the Mac is going to sleep or woke (Electron's power events): calls in flight
 * stop at once instead of failing minutes later, and the diagnostics leave the sleep out.
 */
export async function reportPower(state: 'suspend' | 'resume'): Promise<unknown> {
  if (!client || status !== 'connected') return null;
  return watched(client.api.presence.power.mutate({ state }));
}

/** Runs an allowed write for the renderer, after checking its input. */
/**
 * The main process hands the engine what it read from the calendars on this Mac (D36.14). Not
 * a window call: only the main process, which holds the Calendar permission, sends it.
 */
export async function pushMacEvents(input: { events: unknown[]; denied?: string | null }): Promise<unknown> {
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  return watched(procedure('calendar.pushMacEvents').mutate(input));
}

/** Writes that change what Today shows in the menu bar; the main process re-reads after them. */
const writeListeners = new Set<(path: string) => void>();
export function onEngineWrite(listener: (path: string) => void): () => void {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}

export async function engineWrite(path: unknown, input: unknown): Promise<unknown> {
  const out = await engineWriteChecked(path, input);
  for (const l of writeListeners) l(String(path));
  return out;
}

async function engineWriteChecked(path: unknown, input: unknown): Promise<unknown> {
  if (!isBridgeWrite(path)) throw new Error('That action is not available to the app window.');
  const checked = checkWriteInput(path, input);
  if (path === 'presence.beat') {
    presenceSpace = (checked.spaceId as string | null | undefined) ?? null;
    return reportPresence();
  }
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  const out = await watched(procedure(path).mutate(checked));
  if (path === 'projects.clone' || path === 'projects.adoptFolder') rememberMadeRepo(out);
  return out;
}

type EngineEventListener = (event: BridgeEvent) => void;
const eventListeners = new Set<EngineEventListener>();
let eventSub: { unsubscribe(): void } | undefined;

/**
 * Forwards the engine events windows may see (BRIDGE_EVENTS) to `listener`. Subscribes to the
 * daemon once, on first use, and only for those types.
 */
export function onEngineEvent(listener: EngineEventListener): () => void {
  eventListeners.add(listener);
  subscribeEvents();
  return () => eventListeners.delete(listener);
}

function subscribeEvents(): void {
  if (eventSub || !client || status !== 'connected') return;
  const sub: { unsubscribe(): void } = client.api.events.subscribe.subscribe(
    // The app shows notifications itself while it is subscribed; the daemon stays quiet then.
    { types: [...BRIDGE_EVENTS], showsNotifications: true },
    {
      onData(value) {
        const e = (
          value as {
            data: { seq: number; at: number; type: string; subjectId: string | null; data: unknown };
          }
        ).data;
        if (!(BRIDGE_EVENTS as readonly string[]).includes(e.type)) return;
        const event: BridgeEvent = {
          seq: e.seq,
          at: e.at,
          type: e.type as BridgeEvent['type'],
          subjectId: e.subjectId,
          data: (e.data ?? {}) as Record<string, unknown>,
        };
        for (const l of eventListeners) l(event);
      },
      onError() {
        // The engine ended the stream: subscribe again shortly, on whichever client is in use
        // then (the link may be moving to a new engine).
        if (eventSub !== sub) return;
        eventSub = undefined;
        setTimeout(subscribeEvents, 2000).unref();
      },
    },
  );
  eventSub = sub;
}

/**
 * Streams one of a space's terminals to a window (ADR 0064). The engine checks the space owns
 * it; the stream ends with the terminal, or with `{ error }` when the engine goes away.
 */
export function attachTerminal(
  spaceId: string,
  id: string,
  from: number,
  send: (chunk: TerminalStreamChunk) => void,
): () => void {
  if (!ID.test(spaceId) || !ID.test(id) || !Number.isSafeInteger(from) || from < 0) {
    send({ error: 'Not a terminal.' });
    return () => {};
  }
  if (!client || status !== 'connected') {
    send({ error: 'Not connected to the engine.' });
    return () => {};
  }
  const sub: { unsubscribe(): void } = client.api.terminals.attach.subscribe(
    { spaceId, id, from },
    {
      onData(chunk) {
        send(chunk as TerminalStreamChunk);
      },
      onError(error) {
        send({ error: error instanceof Error ? error.message : 'The terminal stream stopped.' });
      },
    },
  );
  return () => sub.unsubscribe();
}

export async function disconnectEngine(): Promise<void> {
  eventSub?.unsubscribe();
  eventSub = undefined;
  client = undefined;
  await link.stop();
  setStatus('offline');
}

/** Daemon writes the main process makes on the app's behalf. Each has its own bridge call. */
const MAIN_MUTATIONS = ['editor.open'] as const;
type MainMutation = (typeof MAIN_MUTATIONS)[number];

/** Runs one of the main process's allowed mutations. */
export async function engineMutation(path: MainMutation, input: unknown): Promise<unknown> {
  if (!(MAIN_MUTATIONS as readonly string[]).includes(path))
    throw new Error('That procedure is not allowed.');
  if (!client || status !== 'connected') throw new Error('Not connected to the engine.');
  return watched(procedure(path).mutate(input));
}
