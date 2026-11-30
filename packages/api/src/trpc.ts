import { initTRPC } from '@trpc/server';
import type { Core, DashboardsService, SpaceListening } from '@strukt/core';
import type {
  EditorLayers,
  ImportChoice,
  ImportPreview,
  ImportResult,
  ThemeService,
  UserData,
  UserFile,
} from '@strukt/editor';
import type { McpHost } from '@strukt/provider-mcp';
import type { SkillsService } from '@strukt/skills';
import type { HomeService } from '@strukt/home';
import type { GovernorStatus, ManualStart, MemoryPoint, UsageSample } from '@strukt/governor';
import {
  isStruktError,
  type DiagnosticsStatus,
  type Logger,
  type SecretStoreInfo,
  type WindowReport,
} from '@strukt/shared';
import { ZodError } from 'zod';
import { struktCodeFor, toTRPCError, zodIssues, type ApiErrorData } from './errors';
import type { ProcedureMeta } from './meta';

/** What the daemon gives every call besides the domain services. */
export interface DaemonControl {
  readonly pid: number;
  readonly version: string;
  /** The commit the daemon was built from, or `dev` when it runs from the sources (D19.2). */
  readonly build?: string;
  readonly startedAt: number;
  /** Where this engine keeps secrets: the Keychain under its data folder's service, or memory. */
  /** The data folder it runs on (`STRUKT_HOME`). */
  readonly dataDir?: string;
  readonly secretStore?: SecretStoreInfo;
  /** Seconds since the last engine tick finished, or null before the first. */
  lastTickAgeMs(): number | null;
  /** Asks the daemon to shut down cleanly after this call answers. */
  requestStop(reason: string): void;
  /** Today's plan, calendars or focus changed: the Today scheduler re-arms (ADR 0078). */
  todayChanged?(): void;
  /** Someone is at a window: housekeeping runs at full speed. */
  markUserActive(): void;
  /** Open subscription connections (windows, CLI watchers). */
  connections(): number;
  /** Every call counts as activity for the idle shutdown. */
  noteCall(): void;
  /** The engine's background jobs and when each runs, for Activity. */
  housekeeping?(): {
    name: string;
    intervalMs: number;
    effectiveMs: number;
    lastRunAt: number | null;
    /** When it last finished without an error (the age of its data). */
    lastOkAt?: number | null;
    /** Why it waits: offline, or off in low-bandwidth mode. */
    paused?: 'offline' | 'low_bandwidth' | null;
    network?: boolean;
  }[];
  /** The catch-up refresh: every job that uses the network, now (D16.4). */
  catchUp?(): Promise<void>;
  /** Whether you count as away (housekeeping slows down). */
  away?(): boolean;
  /** The Mac is going to sleep, or woke (the app's power events): calls in flight stop. */
  power?(state: 'suspend' | 'resume'): void;
  /** The daemon's log file, for Activity's Logs. */
  logFile?: string;
  /** Dev preview mode: a copy of your data that starts no work and no agents (D17.5). */
  preview?: boolean;
  /** Copies your data for a dev preview build; the copy's folder. */
  previewCopy?(): { to: string };
}

/** The editor server (VSCodium REH) as the API sees it. Its token never leaves the daemon's data folder. */
export interface EditorControl {
  /** Starts the server if needed. */
  start(): Promise<{ remoteAuthority: string; commit: string; generation: number }>;
  stop(): Promise<void>;
  /** An editor is open; keeps the server from its idle stop. */
  touch(): void;
  status(): {
    state: 'stopped' | 'starting' | 'running' | 'restarting' | 'failed';
    pid: number | null;
    port: number | null;
    restarts: number;
    lastError: string | null;
    /** Counts server starts; open frames reconnect when it changes. */
    generation: number;
    stoppedBecause: 'idle' | null;
    /** While the server is being downloaded or unpacked: what and how far (0 to 100). */
    install: { phase: 'downloading' | 'installing'; percent: number | null } | null;
    /** While extensions install: how many, how many are done and the one installing now. */
    extensions?: { total: number; done: number; current: string | null } | null;
    /** Counts installs that added extensions; a frame opened at a lower count loads again. */
    extensionsRevision?: number;
  };
  /** The pinned workbench and server versions. */
  readonly versions: { workbench: string; vscode: string; server: string; commit: string };
  /** Your editor settings, keybindings and snippets, as every space's editor applies them. */
  userData(): UserData;
  /** Keeps a change you made in an editor's settings or keybindings, for every space. */
  saveUserData(file: UserFile, content: string): void;
  /**
   * Layered editor settings (ADR 0012): projects and spaces keep what they change on top of the
   * app's. Without it every space's editor uses the app's settings.
   */
  layers?: EditorLayers;
  /**
   * Keeps a snippet file for every space (null: you deleted it): one you made or changed in an
   * editor, or one an import brought. Snippets are app-level only (ADR 0013).
   */
  saveSnippet(name: string, content: string | null): void;
  /** What an import from VS Code would bring over (reads VS Code's files, asks Open VSX). */
  importPreview(): Promise<ImportPreview>;
  /** Imports from VS Code: settings, keybindings, snippets and extensions from Open VSX. */
  importFromVsCode(choice: ImportChoice): Promise<ImportResult>;
  /**
   * One theme for the app and every editor (ADR 0036): what you can pick, theme extensions on
   * Open VSX, and applying one to your editor settings.
   */
  themes: ThemeService;
}

/** A space's run command (the project's `commands.run`) and its output, for the editor's Run tab. */
export interface RunStatus {
  /** `idle` before the first run; `exited` ended on its own (0), `failed` with an error. */
  state: 'idle' | 'running' | 'stopped' | 'exited' | 'failed';
  command: string | null;
  /** The space's first port, passed as PORT. */
  port: number | null;
  pid: number | null;
  exitCode: number | null;
  startedAt: number | null;
  /** Output lines after the `afterSeq` asked for, colors stripped. */
  lines: { seq: number; text: string }[];
  /** The last line's number, to ask for only what is new next time. */
  lastSeq: number;
}

export interface RunControl {
  start(spaceId: string, input: { command: string; cwd: string; port: number | null }): RunStatus;
  stop(spaceId: string): Promise<RunStatus>;
  restart(spaceId: string, input: { command: string; cwd: string; port: number | null }): Promise<RunStatus>;
  status(spaceId: string, afterSeq?: number): RunStatus;
  stopAll(): Promise<void>;
}

/** What a space listens on (D34.1): its processes' TCP ports and the URLs its output printed. */
export interface ListeningControl {
  listening(spaceId: string): Promise<SpaceListening>;
}

/** A file in the editor, a selection and a problem, as the editor_context tool tells the agent. */
export interface EditorContextReport {
  openFiles: string[];
  active: {
    path: string;
    selection: { startLine: number; startColumn: number; endLine: number; endColumn: number };
    selectedText: string;
  } | null;
  problems: {
    path: string;
    line: number;
    column: number;
    severity: 'error' | 'warning' | 'info';
    message: string;
    source?: string | undefined;
    code?: string | undefined;
  }[];
}

/** The last editor context each space's frame reported, kept in the daemon's memory only. */
export interface EditorContextControl {
  report(spaceId: string, report: EditorContextReport): void;
}

/** One of a space's terminals (ADR 0064). */
export interface TerminalInfo {
  id: string;
  spaceId: string;
  title: string;
  pid: number;
  /** The program running in it now (`node`), or null while the shell waits for a command. */
  running: string | null;
  startedAt: number;
}

/** A terminal's output from `offset` on, or its end. */
export type TerminalChunk = { offset: number; data: string } | { exit: number | null };

/** A space's terminals (ADR 0064), the daemon's: shells it runs for you in the space's folder. */
export interface TerminalControl {
  /** Stops the space's terminals and what runs in them. Resolves with how many it stopped. */
  stop(spaceId: string, folder: string | null): Promise<number>;
  list(spaceId: string): TerminalInfo[];
  get(id: string): TerminalInfo | null;
  open(
    spaceId: string,
    input: {
      cwd: string;
      env: Record<string, string>;
      cols: number;
      rows: number;
      command?: string[];
      title?: string;
    },
  ): TerminalInfo;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  close(id: string): Promise<void>;
  attach(id: string, from: number, listener: (chunk: TerminalChunk) => void): () => void;
}

/** A recent event for the Memory timeline and the Events list in Activity. */
export interface ActivityEvent {
  seq: number;
  at: number;
  type: string;
  subjectId: string | null;
  data: Record<string, unknown>;
}

/** The memory governor as the API sees it (the daemon's; missing off macOS). */
export interface GovernorControl {
  status(): GovernorStatus;
  /** The last sample's process groups and per-space totals. */
  usage(): UsageSample | null;
  /** Memory readings averaged over the window, and the events in it. */
  timeline(windowMs: number): { points: MemoryPoint[]; events: ActivityEvent[] };
  /** A space you started: never held back; under pressure the governor makes room. */
  manualStart(spaceId: string): ManualStart;
}

/** The local diagnostics recorder (ADR 0033), the daemon's. Everything stays on this Mac. */
export interface DiagnosticsControl {
  status(): DiagnosticsStatus;
  /** Turns recording on or off (the `diagnostics.record` setting) and answers with the status. */
  setRecording(on: boolean): DiagnosticsStatus;
  /** What the samples from `from` to `to` add up to, as data and as Markdown. */
  summary(from: number, to: number): { summary: unknown; markdown: string };
  /** The summary plus the raw samples and log counts, unless `summaryOnly`. */
  export(from: number, to: number, summaryOnly: boolean): unknown;
  /** The window's numbers for the next sample. */
  report(report: WindowReport): { recording: boolean };
  /** A procedure answered after `ms`. Free when recording is off. */
  noteCall(path: string, ms: number, ok: boolean): void;
}

export interface ApiContext {
  core: Core;
  daemon: DaemonControl;
  editor: EditorControl;
  run: RunControl;
  /** A space's terminals (the daemon's, on macOS). */
  terminals?: TerminalControl;
  /** What each space listens on (the daemon's, on macOS). */
  listening?: ListeningControl;
  /** What each space's editor shows, for its agent's editor_context tool (the daemon's). */
  editorContext?: EditorContextControl;
  governor?: GovernorControl;
  /** MCP servers you added (the daemon's). */
  mcp?: McpHost;
  /** Skills through the Skills CLI (the daemon's). */
  skills?: SkillsService;
  /** Home's chat, cards and memory (the daemon's). */
  home?: HomeService;
  /** Dashboards: cached results and the refresh scheduler (the daemon's). */
  dashboards?: DashboardsService;
  /** Local diagnostics (the daemon's). */
  diagnostics?: DiagnosticsControl;
  log: Logger;
}

const t = initTRPC
  .context<ApiContext>()
  .meta<ProcedureMeta>()
  .create({
    isDev: false,
    errorFormatter({ shape, error }) {
      const data: ApiErrorData = {
        code: shape.data.code,
        httpStatus: shape.data.httpStatus,
        ...(shape.data.path ? { path: shape.data.path } : {}),
        struktCode: struktCodeFor(error),
        ...(zodIssues(error) ? { issues: zodIssues(error) } : {}),
      };
      return { ...shape, data };
    },
  });

/** The same procedure failing with the same code is logged at most this often. */
export const FAILED_PROCEDURE_LOG_EVERY_MS = 60_000;
const failedProcedures = new Map<string, { at: number; skipped: number }>();

/**
 * A procedure that failed with an expected error (not found, conflict, bad input, unavailable)
 * leaves one warn line: its path and codes, never its input or message, so diagnostics can tie
 * a failure to what you saw. The same path and code at most once a minute, with a count.
 */
export function logFailedProcedure(
  log: Pick<Logger, 'warn'>,
  path: string,
  code: string,
  struktCode: string | undefined,
  why?: string,
  at = Date.now(),
): void {
  const key = `${path}|${code}|${struktCode ?? ''}|${why ?? ''}`;
  const last = failedProcedures.get(key);
  if (last && at - last.at < FAILED_PROCEDURE_LOG_EVERY_MS) {
    last.skipped++;
    return;
  }
  failedProcedures.set(key, { at, skipped: 0 });
  if (failedProcedures.size > 500)
    for (const [k, v] of failedProcedures)
      if (at - v.at >= FAILED_PROCEDURE_LOG_EVERY_MS) failedProcedures.delete(k);
  log.warn(
    {
      path,
      code,
      ...(struktCode ? { struktCode } : {}),
      ...(why ? { why } : {}),
      ...(last?.skipped ? { repeated: last.skipped } : {}),
    },
    'procedure failed',
  );
}

/** Flags a domain error carries that say why it failed, with no content: a word for the log. */
const WHY_FLAGS = ['timeout', 'interrupted', 'stopped', 'offline'] as const;
function whyOf(cause: unknown): string | undefined {
  if (!isStruktError(cause) || !cause.details) return undefined;
  const flag = WHY_FLAGS.find((f) => cause.details![f] !== undefined && cause.details![f] !== false);
  if (flag) return flag;
  const reason = cause.details.reason;
  return typeof reason === 'string' && /^[a-z_]{1,40}$/.test(reason) ? reason : undefined;
}

/** Turns domain errors into typed API errors and logs unexpected ones. */
const errors = t.middleware(async ({ next, ctx, path, type }) => {
  ctx.daemon.noteCall();
  // Subscriptions stay open; only queries and mutations are timed.
  const started = ctx.diagnostics && type !== 'subscription' ? performance.now() : null;
  const result = await next();
  if (started !== null) ctx.diagnostics!.noteCall(path, performance.now() - started, result.ok);
  if (!result.ok) {
    const raw = result.error;
    // Thrown domain errors arrive wrapped as INTERNAL; bad input arrives with its ZodError as cause.
    const unwrap = raw.cause && (raw.code === 'INTERNAL_SERVER_ERROR' || raw.cause instanceof ZodError);
    const error = unwrap ? toTRPCError(raw.cause) : raw;
    if (error.code === 'INTERNAL_SERVER_ERROR')
      ctx.log.error({ err: error.cause ?? error, path }, 'call failed');
    else logFailedProcedure(ctx.log, path, error.code, struktCodeFor(error), whyOf(error.cause));
    return { ...result, error };
  }
  return result;
});

export const router = t.router;
export const procedure = t.procedure.use(errors);
export const createCallerFactory = t.createCallerFactory;
