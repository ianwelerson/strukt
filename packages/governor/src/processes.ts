import { listProcesses, processDetails, type ProcessDetails, type ProcessEntry } from '@strukt/native-darwin';

/**
 * Finding the processes each space runs. Strukt starts every agent with `STRUKT_SPACE_ID`, and
 * everything the agent runs inherits it. Processes Strukt must never touch carry
 * `STRUKT_PROCESS` (the editor server, MCP servers, your terminals and Run panel).
 */
export const SPACE_MARKER = 'STRUKT_SPACE_ID';
export const PROCESS_MARKER = 'STRUKT_PROCESS';

/** `STRUKT_PROCESS` values. Every one of them is protected. */
export const PROTECTED_MARKERS = {
  reh: 'editor',
  editor: 'editor',
  mcp: 'helper',
  terminal: 'terminal',
  run: 'terminal',
  strukt: 'strukt',
  /** The checks browser and the local checks Strukt runs for a space: counted toward it. */
  browser: 'helper',
  checks: 'helper',
} as const satisfies Record<string, GroupKind>;

export type GroupKind =
  /** The agent process itself: never touched. */
  | 'agent'
  /** A command the agent runs through its shell (tests, builds): may be frozen. */
  | 'tool'
  /** A tool command that serves or watches (dev servers, watchers): may be frozen, never "hung". */
  | 'server'
  /** Anything else the agent started directly (MCP servers, search helpers): never touched. */
  | 'helper'
  /** The editor server and its extension hosts: never touched. */
  | 'editor'
  /** Your terminals and Run panel: never touched. */
  | 'terminal'
  /** Strukt's own processes. */
  | 'strukt'
  /** A space's process whose agent is gone (its parent died). */
  | 'stray';

export interface ProcessSource {
  list(): ProcessEntry[];
  details(pid: number): ProcessDetails | null;
}

/** This Mac's processes, through the native addon. */
export const nativeProcessSource = (): ProcessSource => ({ list: listProcesses, details: processDetails });

export interface ProcessInfo {
  pid: number;
  ppid: number;
  startMs: number;
  name: string;
  /** The command line, shortened. */
  command: string;
  bytes: number;
  cpuNs: number;
  stopped: boolean;
}

export interface GroupInfo {
  /** Stable while its first process lives: `<space or kind>:<pid>:<start>`. */
  id: string;
  spaceId: string | null;
  kind: GroupKind;
  /** What it is, in a few words ("vitest run", "Claude agent"). */
  label: string;
  protected: boolean;
  rootPid: number;
  processes: ProcessInfo[];
  bytes: number;
  cpuNs: number;
  /** Every process in the group is stopped. */
  stopped: boolean;
}

export interface ProcessSnapshot {
  at: number;
  groups: GroupInfo[];
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'tcsh', 'csh']);
const SERVER =
  /(^|[\s/])(vite|next|nuxt|astro|remix|webpack-dev-server|nodemon|tsx watch|serve|http-server|live-server)(\s|$)|(^|\s)(run\s+)?(dev|serve|start|watch|preview)(\s|$)|--watch|\s-w(\s|$)/;

const keyOf = (p: { pid: number; startMs: number }) => `${p.pid}:${Math.round(p.startMs)}`;

/** The command a shell runs: Claude Code wraps tool commands as `… && eval '<cmd>' …`. */
export function shellCommand(args: readonly string[]): string | undefined {
  const c = args.indexOf('-c');
  const script = c >= 0 ? args.slice(c + 1).find((a) => !a.startsWith('-')) : undefined;
  if (!script) return undefined;
  const evaled = /eval '((?:[^']|'\\'')*)'/.exec(script)?.[1]?.replace(/'\\''/g, "'");
  return (evaled ?? script).trim();
}

const short = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Markers the engine knows for a process it started itself (a terminal's shell). */
export interface ProcessTag {
  space: string;
  process: string;
}

/** Looks at process details once per process (pid and start time), and forgets gone ones. */
export class DetailsCache {
  private known = new Map<string, ProcessDetails | null>();

  constructor(private readonly source: ProcessSource) {}

  get(p: ProcessEntry): ProcessDetails | null {
    const key = keyOf(p);
    if (!this.known.has(key)) this.known.set(key, this.source.details(p.pid));
    return this.known.get(key)!;
  }

  prune(live: readonly ProcessEntry[]): void {
    const keep = new Set(live.map(keyOf));
    for (const key of this.known.keys()) if (!keep.has(key)) this.known.delete(key);
  }
}

/**
 * Sorts your processes into groups per space. Only processes that carry Strukt's markers (or
 * are Strukt itself) are included; everything else on the Mac is left out and never touched.
 */
export function scanProcesses(
  source: ProcessSource,
  selfPid: number,
  now: number,
  cache: DetailsCache = new DetailsCache(source),
  tagged?: ReadonlyMap<number, ProcessTag>,
): ProcessSnapshot {
  const list = source.list();
  cache.prune(list);
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const children = new Map<number, ProcessEntry[]>();
  for (const p of list) {
    if (p.pid === p.ppid) continue;
    const kids = children.get(p.ppid) ?? [];
    kids.push(p);
    children.set(p.ppid, kids);
  }
  const markers = new Map<number, { space?: string; process?: string; args: string[] }>();
  for (const p of list) {
    if (p.pid <= 1) continue;
    const d = p.pid === selfPid ? null : cache.get(p);
    // The engine's own terminals: their shells' markers, which macOS may hide (/bin/zsh).
    const tag = tagged?.get(p.pid);
    const space = tag?.space ?? d?.env[SPACE_MARKER];
    const marker = tag?.process ?? d?.env[PROCESS_MARKER];
    markers.set(p.pid, {
      ...(space ? { space } : {}),
      ...(marker ? { process: marker } : {}),
      args: d?.args ?? [],
    });
  }
  const info = (p: ProcessEntry): ProcessInfo => ({
    pid: p.pid,
    ppid: p.ppid,
    startMs: p.startMs,
    name: p.name,
    command: short(markers.get(p.pid)?.args.join(' ') || p.name, 200),
    bytes: p.footprint,
    cpuNs: p.cpuNs,
    stopped: p.stopped,
  });
  const taken = new Set<number>([selfPid, 1]);
  /** A process and its descendants not already in a group. */
  const subtree = (root: ProcessEntry): ProcessEntry[] => {
    const out: ProcessEntry[] = [];
    const stack = [root];
    while (stack.length) {
      const p = stack.pop()!;
      if (taken.has(p.pid) && p !== root) continue;
      taken.add(p.pid);
      out.push(p);
      for (const k of children.get(p.pid) ?? []) if (!taken.has(k.pid)) stack.push(k);
    }
    return out;
  };
  const groups: GroupInfo[] = [];
  const add = (
    kind: GroupKind,
    spaceId: string | null,
    members: ProcessEntry[],
    label: string,
    isProtected: boolean,
  ) => {
    const root = members[0]!;
    const processes = members.map(info);
    groups.push({
      id: `${spaceId ?? kind}:${root.pid}:${Math.round(root.startMs)}`,
      spaceId,
      kind,
      label: short(label),
      protected: isProtected,
      rootPid: root.pid,
      processes,
      bytes: processes.reduce((n, p) => n + p.bytes, 0),
      cpuNs: processes.reduce((n, p) => n + p.cpuNs, 0),
      stopped: processes.every((p) => p.stopped),
    });
  };

  const self = byPid.get(selfPid);
  if (self) add('strukt', null, [self], 'Strukt engine', true);

  // Protected markers first: the editor server, your terminals, MCP servers Strukt started.
  // Terminals go before the rest: the editor's terminals run under the editor server, and each
  // is its space's own group, not part of the server's.
  const isTerminal = (p: ProcessEntry) => markers.get(p.pid)?.process === 'terminal';
  for (const p of [...list.filter(isTerminal), ...list.filter((x) => !isTerminal(x))]) {
    const m = markers.get(p.pid);
    if (!m?.process || taken.has(p.pid)) continue;
    const parent = markers.get(p.ppid);
    if (parent?.process === m.process) continue; // part of a group found from its root
    const kind: GroupKind = PROTECTED_MARKERS[m.process as keyof typeof PROTECTED_MARKERS] ?? 'helper';
    const label =
      kind === 'editor'
        ? 'Editor server'
        : kind === 'terminal'
          ? 'Terminal'
          : kind === 'strukt'
            ? 'Strukt'
            : p.name;
    add(kind, m.space ?? null, subtree(p), label, true);
  }

  // Agents: a space-tagged process started by Strukt itself. Its direct children are its tools.
  for (const p of list) {
    const m = markers.get(p.pid);
    if (!m?.space || taken.has(p.pid) || p.ppid !== selfPid) continue;
    taken.add(p.pid);
    add('agent', m.space, [p], 'Claude agent', true);
    for (const kid of children.get(p.pid) ?? []) {
      if (taken.has(kid.pid)) continue;
      const members = subtree(kid);
      const km = markers.get(kid.pid);
      if (!SHELLS.has(kid.name)) {
        add('helper', m.space, members, km?.args.join(' ') || kid.name, true);
        continue;
      }
      const cmd = shellCommand(km?.args ?? []);
      // Shells are judged by the command they run, not their wrapper (`< /dev/null`).
      const all = members.map((x) => {
        const args = markers.get(x.pid)?.args ?? [];
        return SHELLS.has(x.name) ? (shellCommand(args) ?? '') : args.join(' ') || x.name;
      });
      const heaviest = [...members]
        .filter((x) => !SHELLS.has(x.name))
        .sort((a, b) => b.footprint - a.footprint)[0];
      const label =
        cmd ?? (heaviest ? (markers.get(heaviest.pid)?.args.join(' ') ?? heaviest.name) : kid.name);
      const kind: GroupKind = all.some((c) => SERVER.test(c)) || SERVER.test(label) ? 'server' : 'tool';
      add(kind, m.space, members, label, false);
    }
  }

  // Strays: a space's process whose agent is gone (reparented, usually to launchd).
  for (const p of list) {
    const m = markers.get(p.pid);
    if (!m?.space || taken.has(p.pid)) continue;
    const parent = markers.get(p.ppid);
    if (parent?.space === m.space && !taken.has(p.ppid)) continue; // found from its own root
    add('stray', m.space, subtree(p), shellCommand(m.args) ?? (m.args.join(' ') || p.name), false);
  }
  return { at: now, groups };
}

/** True when the process is still the one in the snapshot and still carries the space marker. */
export function stillOurs(
  source: ProcessSource,
  p: Pick<ProcessInfo, 'pid' | 'startMs'>,
  spaceId: string,
  current: ReadonlyMap<number, ProcessEntry>,
): boolean {
  const live = current.get(p.pid);
  if (!live || Math.round(live.startMs) !== Math.round(p.startMs)) return false;
  const d = source.details(p.pid);
  if (!d || d.env[SPACE_MARKER] !== spaceId) return false;
  const marker = d.env[PROCESS_MARKER];
  return !marker || !(marker in PROTECTED_MARKERS);
}
