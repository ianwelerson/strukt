/**
 * The host seam (ADR 0071). The core's services run in more than one place: Strukt for Mac's
 * engine, a plugin inside another app, a future dashboards app. Everything that depends on where
 * they run goes through this interface, so a service never imports an app or a plugin API.
 *
 * A host gives what it can. A part it doesn't have is left out, and the service that needs it
 * says it isn't available there.
 */

/** A place work happens: a worktree on its own branch, or a project's main folder. */
export interface HostWorkspace {
  id: string;
  name: string;
  projectId: string | null;
  /** The folder on disk. */
  path: string;
  branch: string | null;
  /** The agent's state as the host knows it, when it knows. */
  agent?: AgentState;
}

export type AgentState = 'working' | 'waiting' | 'blocked' | 'done' | 'idle';

export interface HostProject {
  id: string;
  name: string;
  path: string;
}

export interface HostWorkspaces {
  list(): Promise<HostWorkspace[]>;
  projects(): Promise<HostProject[]>;
  /**
   * A new worktree workspace on its own branch, from `base` when given. With `agent`, the host
   * starts that agent in it with `prompt` as its first message.
   */
  create(input: {
    projectId: string;
    name: string;
    base?: string;
    agent?: string;
    prompt?: string;
  }): Promise<{ id: string }>;
  /** Shows a workspace to the person. */
  open(workspaceId: string): Promise<void>;
}

/** An MCP server added to one agent launch. */
export interface LaunchServer {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface HostAgents {
  /** Starts an agent in a workspace with a first prompt and, for that launch only, MCP servers. */
  launch(input: {
    workspaceId: string;
    agent: string;
    prompt: string;
    servers?: LaunchServer[];
  }): Promise<{ terminalId: string | null }>;
  /** Text into an agent's terminal between turns (never while it works). */
  send(workspaceId: string, text: string): Promise<boolean>;
  /** Stops the agent's running turn. Its session stays. */
  interrupt(workspaceId: string): Promise<void>;
  /** Called when an agent's state changes. Returns the way to stop listening. */
  onChange(listener: (workspaceId: string, state: AgentState) => void): () => void;
}

export interface HostStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface HostSettings {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  onChange(listener: () => void): () => void;
}

/** This machine's memory, the way the governor counts it. */
export interface MemoryReading {
  total: number;
  free: number;
  inactive: number;
  speculative: number;
  purgeable: number;
  swapUsed: number;
  swapTotal: number;
  /** Kernel pressure: 1 normal, 2 warning, 4 critical. */
  pressure: number;
  /** The kernel's share of memory available, 0 to 100 (kern.memorystatus_level); missing when unread. */
  available?: number;
}

/** One process, as the governor's scanner reads it. */
export interface HostProcess {
  pid: number;
  ppid: number;
  pgid: number;
  startMs: number;
  stopped: boolean;
  name: string;
  /** Its memory: the footprint where the host can read it, else resident memory. */
  footprint: number;
  cpuNs: number;
}

export interface HostProcessInfo {
  args: string[];
  /** The folder it runs in, or null when it can't be read. */
  cwd: string | null;
}

export type HostSignal = 'SIGSTOP' | 'SIGCONT' | 'SIGKILL' | 'SIGINT';

export interface HostMachine {
  memory(): Promise<MemoryReading>;
  /** This user's processes. */
  processes(): Promise<HostProcess[]>;
  /** Command lines and folders of some processes. */
  info(pids: number[]): Promise<Map<number, HostProcessInfo>>;
  /** Signals a process only while it's the one that started at startMs. */
  signal(pid: number, signal: HostSignal, startMs: number): Promise<boolean>;
  /** Keeps the machine awake (not the display) until released. */
  keepAwake(on: boolean): void;
}

export interface Host {
  /** Where it runs, for what the services say ("in Strukt", or the host app's name). */
  name: string;
  workspaces?: HostWorkspaces;
  agents?: HostAgents;
  storage?: HostStore;
  /** Encrypted, never written to files or logs. */
  secrets?: HostStore;
  settings?: HostSettings;
  notify?(title: string, body: string): void;
  machine?: HostMachine;
  log(message: string): void;
}

/** The part of a host a service needs, or a plain error naming the host. */
export function need<K extends keyof Host>(host: Host, part: K): NonNullable<Host[K]> {
  const v = host[part];
  if (v === undefined || v === null) throw new Error(`${String(part)} isn't available in ${host.name}.`);
  return v as NonNullable<Host[K]>;
}

/**
 * The share of memory the governor calls free: the kernel's own level when the host reads it (what
 * macOS decides pressure on), else the page count (`countedShare`).
 */
export const freeShare = (m: MemoryReading): number =>
  m.available !== undefined && m.available >= 0 && m.available <= 100 ? m.available / 100 : countedShare(m);

/** Free, inactive, speculative and purgeable pages, as a share of total: the measure before the kernel's. */
export const countedShare = (m: MemoryReading): number =>
  Math.min(1, (m.free + m.inactive + m.speculative + m.purgeable) / m.total);

/** The share of swap in use. */
export const swapShare = (m: MemoryReading): number => (m.swapTotal > 0 ? m.swapUsed / m.swapTotal : 0);

/**
 * Which workspace a folder belongs to: the longest workspace path that contains it. Lets a host
 * that can't read process environments tie processes to workspaces by where they run.
 */
export function workspaceOfFolder(
  cwd: string | null,
  workspaces: readonly { id: string; path: string }[],
): string | undefined {
  if (!cwd) return undefined;
  let best: { id: string; path: string } | undefined;
  for (const w of workspaces) {
    if (!w.path) continue;
    const root = w.path.endsWith('/') ? w.path : `${w.path}/`;
    if ((cwd === w.path || cwd.startsWith(root)) && (!best || w.path.length > best.path.length)) best = w;
  }
  return best?.id;
}
