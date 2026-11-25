/**
 * The channel between the strukt-vscode extension (running in an editor frame) and the app.
 *
 * The extension never talks to the daemon and never holds a token. It posts a request to the
 * frame's parent (the app window); the window checks the method and its params here, adds the
 * frame's own space id (the extension can't pick another space) and calls the engine through
 * the app's checked bridge. Answers go back to the frame's origin only.
 */
export const EXT_REQUEST = 'strukt-ext-request';
export const EXT_RESPONSE = 'strukt-ext-response';
export const EXT_EVENT = 'strukt-ext-event';

/** One AI change in a file, as it stands in the working tree now. */
export interface AiHunk {
  /** Stable for the turn and the change; Keep and Revert name it. */
  id: string;
  turnId: string;
  /** "turn 4": the turn's number in its chapter. */
  turnSeq: number;
  path: string;
  /**
   * 1-based line in the working file where the AI's lines start. For a pure deletion, the line
   * the removed text sat before (one past the end when it was at the end).
   */
  line: number;
  /** How many of the file's lines now are the AI's. */
  added: number;
  /** The lines the AI removed or replaced, as they were. */
  removed: string[];
  /**
   * `live`: the AI's lines are in the file as it wrote them. `edited`: you changed them (or
   * lines right at the deletion point) since, so Revert won't guess and is off.
   */
  state: 'live' | 'edited';
  /** From the latest turn. */
  thisTurn: boolean;
}

export interface AiFileHunks {
  path: string;
  hunks: AiHunk[];
}

export interface AiTurnRef {
  id: string;
  seq: number;
  /** Whether the turn is still running (its changes are read from the working tree). */
  running: boolean;
}

/** Every file with AI changes that are still in the working tree, newest turn first. */
export interface AiHunks {
  available: boolean;
  /** The latest turn, if any. */
  turn: AiTurnRef | null;
  /** Who made them, for labels ("Claude's changes"). */
  agent: string;
  files: AiFileHunks[];
  /** One line per turn, from what the agent said at the end of it, when it said something. */
  summaries?: Record<string, string>;
}

/** A file as a turn found it (`before`) or left it (`after`). */
export interface TurnFile {
  exists: boolean;
  text: string;
}

export interface TurnFiles {
  turn: AiTurnRef | null;
  /** Files the AI wrote in the turn. */
  paths: string[];
}

/** One line of the Agent log: a step, your message, the agent's text or an error. */
export interface AgentLogEntry {
  kind: 'tool' | 'you' | 'agent' | 'error';
  text: string;
  /** Who the agent is, for labels. */
  agent: string;
}

/** The space's run command and its output (the Run tab). */
export interface RunState {
  state: 'idle' | 'running' | 'stopped' | 'exited' | 'failed';
  command: string | null;
  port: number | null;
  exitCode: number | null;
  lines: { seq: number; text: string }[];
  lastSeq: number;
}

export interface ExtMethods {
  /** Every AI hunk in the space, or in one file. */
  'changes.hunks': { params: { path?: string }; result: AiHunks };
  /** Accepts a hunk: it stops showing as an AI change. */
  'changes.keep': { params: { hunkId: string }; result: { kept: true } };
  /** Removes only the AI's lines of one hunk from the working file. */
  'changes.revert': { params: { hunkId: string }; result: { path: string } };
  /** The files a turn changed (the latest turn when `turnId` is left out). */
  'changes.turn': { params: { turnId?: string }; result: TurnFiles };
  /** One file before or after a turn, for the Turn diff. */
  'changes.turnFile': {
    params: { turnId: string; path: string; side: 'before' | 'after' };
    result: TurnFile;
  };
  /** The latest turn's steps and messages, for the Agent log. */
  'ai.log': { params: Record<string, never>; result: { entries: AgentLogEntry[] } };
  /** The run command's state and its output after line `afterSeq`. */
  'run.status': { params: { afterSeq?: number }; result: RunState };
  /** Starts the project's run command in this space (with its ports). */
  'run.start': { params: Record<string, never>; result: RunState };
  'run.stop': { params: Record<string, never>; result: RunState };
  'run.restart': { params: Record<string, never>; result: RunState };
  /** Puts text in the AI composer for you to edit and send. Nothing is sent. */
  'ai.draft': { params: { text: string }; result: { drafted: true } };
  /**
   * Opens Create ticket in the app, prefilled. Nothing is filed: you pick the tracker, check
   * the ticket and confirm it there.
   */
  'ticket.draft': { params: { title: string; description: string }; result: { opened: true } };
}
export type ExtMethod = keyof ExtMethods;

export interface ExtRequest<M extends ExtMethod = ExtMethod> {
  type: typeof EXT_REQUEST;
  id: number;
  method: M;
  params: ExtMethods[M]['params'];
}

export interface ExtResponse {
  type: typeof EXT_RESPONSE;
  id: number;
  result?: unknown;
  error?: string;
}

/**
 * Something on the app's side: the changes moved (the extension refreshes), or Take over opens
 * the AI session in a terminal in the space's folder.
 */
export type ExtEvent =
  | { type: typeof EXT_EVENT; event: 'changes' }
  /** The space's editor went on or off screen: a hidden one stops polling Strukt. */
  | { type: typeof EXT_EVENT; event: 'visibility'; visible: boolean }
  | { type: typeof EXT_EVENT; event: 'terminal'; name: string; command: string[] };

/** A terminal command from the app: a program and its arguments, nothing a shell would read. */
export const isTerminalCommand = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length >= 1 &&
  v.length <= 16 &&
  v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 512 && !x.includes('\0')) &&
  /^[A-Za-z0-9_./-]+$/.test(v[0] as string);

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TEXT = 100_000;

/** A path relative to the space's folder: no absolute paths, no `..` or `.` segments. */
export function isRelativePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 4096 &&
    !path.startsWith('/') &&
    !path.includes('\0') &&
    !path.split('/').some((p) => p === '' || p === '.' || p === '..')
  );
}

type Check = (params: Record<string, unknown>) => boolean;
const only = (params: Record<string, unknown>, keys: string[]) =>
  Object.keys(params).every((k) => keys.includes(k));

const CHECKS: Record<ExtMethod, Check> = {
  'changes.hunks': (p) => only(p, ['path']) && (p.path === undefined || isRelativePath(p.path)),
  'changes.keep': (p) => only(p, ['hunkId']) && typeof p.hunkId === 'string' && ID.test(p.hunkId),
  'changes.revert': (p) => only(p, ['hunkId']) && typeof p.hunkId === 'string' && ID.test(p.hunkId),
  'changes.turn': (p) =>
    only(p, ['turnId']) && (p.turnId === undefined || (typeof p.turnId === 'string' && ID.test(p.turnId))),
  'changes.turnFile': (p) =>
    only(p, ['turnId', 'path', 'side']) &&
    typeof p.turnId === 'string' &&
    ID.test(p.turnId) &&
    isRelativePath(p.path) &&
    (p.side === 'before' || p.side === 'after'),
  'ai.log': (p) => only(p, []),
  'run.status': (p) =>
    only(p, ['afterSeq']) &&
    (p.afterSeq === undefined || (Number.isInteger(p.afterSeq) && (p.afterSeq as number) >= 0)),
  'run.start': (p) => only(p, []),
  'run.stop': (p) => only(p, []),
  'run.restart': (p) => only(p, []),
  'ai.draft': (p) =>
    only(p, ['text']) && typeof p.text === 'string' && p.text.trim().length > 0 && p.text.length <= MAX_TEXT,
  'ticket.draft': (p) =>
    only(p, ['title', 'description']) &&
    typeof p.title === 'string' &&
    p.title.length <= 250 &&
    typeof p.description === 'string' &&
    p.description.length <= MAX_TEXT,
};

export const EXT_METHODS = Object.keys(CHECKS) as ExtMethod[];

/** Narrows an untrusted message to a request with a known method and exactly its params. */
export function parseExtRequest(data: unknown): ExtRequest | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.type !== EXT_REQUEST || typeof m.id !== 'number' || !Number.isInteger(m.id)) return undefined;
  if (typeof m.method !== 'string' || !Object.hasOwn(CHECKS, m.method)) return undefined;
  const params = m.params ?? {};
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return undefined;
  if (!CHECKS[m.method as ExtMethod](params as Record<string, unknown>)) return undefined;
  return { type: EXT_REQUEST, id: m.id, method: m.method as ExtMethod, params } as ExtRequest;
}

/** Narrows an untrusted message to a response, or undefined. */
export function parseExtResponse(data: unknown): ExtResponse | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.type !== EXT_RESPONSE || typeof m.id !== 'number') return undefined;
  return {
    type: EXT_RESPONSE,
    id: m.id,
    ...('result' in m ? { result: m.result } : {}),
    ...(typeof m.error === 'string' ? { error: m.error } : {}),
  };
}

export const isExtEvent = (data: unknown): data is ExtEvent => {
  if (typeof data !== 'object' || data === null) return false;
  const e = data as Record<string, unknown>;
  if (e.type !== EXT_EVENT) return false;
  if (e.event === 'changes') return true;
  if (e.event === 'visibility') return typeof e.visible === 'boolean';
  return (
    e.event === 'terminal' &&
    typeof e.name === 'string' &&
    e.name.length > 0 &&
    e.name.length <= 80 &&
    isTerminalCommand(e.command)
  );
};
