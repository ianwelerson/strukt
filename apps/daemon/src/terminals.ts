import { execFile } from 'node:child_process';
import { nativeProcessSource, scanProcesses, type ProcessSource } from '@strukt/governor';
import type { ProcessEntry } from '@strukt/native-darwin';
import type { Logger } from '@strukt/shared';

/**
 * A space's terminals (R3-4). They are the editor's integrated terminals: shells the editor
 * server's terminal host starts as you, outside the agent's sandbox, in the space's folder, with
 * the space's markers (`STRUKT_SPACE_ID`, `STRUKT_PROCESS=terminal`) in their environment. The
 * governor never freezes them; they stop with the space.
 *
 * macOS doesn't let other processes read the environment of its own programs (`/bin/zsh`,
 * `sleep`), so a shell is found as a child of the terminal host and is the space's when its
 * folder is inside the space's, or when something it runs carries the space's marker.
 */
export interface TerminalDeps {
  source?: ProcessSource;
  selfPid?: number;
  signal?: (pid: number, signal: NodeJS.Signals) => void;
  /** Each process's current folder (`lsof` by default). */
  cwd?: (pids: number[]) => Promise<Map<number, string>>;
  /** How long a terminal has to end after the hang-up before it is killed. */
  graceMs?: number;
}

/** How long a terminal gets to end after its hang-up. */
export const TERMINAL_STOP_GRACE_MS = 2_000;

/** The editor server's terminal host: a node process started with `--type=ptyHost`. */
const isPtyHost = (source: ProcessSource, p: ProcessEntry): boolean =>
  source.details(p.pid)?.args.includes('--type=ptyHost') ?? false;

interface Tree {
  list: ProcessEntry[];
  children: Map<number, ProcessEntry[]>;
  descendants(root: ProcessEntry): ProcessEntry[];
}

function tree(source: ProcessSource): Tree {
  const list = source.list();
  const children = new Map<number, ProcessEntry[]>();
  for (const p of list) {
    if (p.pid === p.ppid) continue;
    children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  }
  return {
    list,
    children,
    descendants(root) {
      const out: ProcessEntry[] = [];
      const stack = [root];
      while (stack.length && out.length < 10_000) {
        const p = stack.pop()!;
        out.push(p);
        stack.push(...(children.get(p.pid) ?? []));
      }
      return out;
    },
  };
}

/** The shells the editor's terminal hosts run (under `serverPid` when given). */
function terminalShells(source: ProcessSource, t: Tree, serverPid?: number): ProcessEntry[] {
  const parent = new Map(t.list.map((p) => [p.pid, p.ppid]));
  const under = (pid: number) => {
    for (let p = parent.get(pid), hops = 0; p !== undefined && p > 1 && hops < 64; p = parent.get(p), hops++)
      if (p === serverPid) return true;
    return false;
  };
  return t.list
    .filter((p) => (serverPid === undefined || p.pid === serverPid || under(p.pid)) && isPtyHost(source, p))
    .flatMap((h) => t.children.get(h.pid) ?? []);
}

/** True while any terminal runs on the editor server `serverPid`: it keeps the server up. */
export function serverHasTerminals(serverPid: number, deps: TerminalDeps = {}): boolean {
  const source = deps.source ?? nativeProcessSource();
  return terminalShells(source, tree(source), serverPid).length > 0;
}

/** Current folders of `pids`, from `lsof` (your own processes only). */
export function lsofCwd(pids: number[]): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  if (!pids.length) return Promise.resolve(found);
  return new Promise((resolve) => {
    execFile(
      '/usr/sbin/lsof',
      ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')],
      { timeout: 5_000 },
      (_error, stdout) => {
        // lsof exits 1 when one of the pids is gone; what it printed still counts.
        let pid = 0;
        for (const line of String(stdout ?? '').split('\n')) {
          if (line.startsWith('p')) pid = Number(line.slice(1));
          else if (line.startsWith('n') && pid) found.set(pid, line.slice(1));
        }
        resolve(found);
      },
    );
  });
}

const inside = (folder: string, path: string) => {
  const root = folder.replace(/\/+$/, '');
  return path === root || path.startsWith(`${root}/`);
};

/**
 * A space's terminals: the shells whose folder is in the space's `folder` or that run something
 * with the space's marker, and any other process that carries it as a terminal. Each comes with
 * everything running under it.
 */
export async function spaceTerminals(
  spaceId: string,
  folder: string | null,
  deps: TerminalDeps = {},
): Promise<ProcessEntry[][]> {
  const source = deps.source ?? nativeProcessSource();
  const t = tree(source);
  const marked = scanProcesses(source, deps.selfPid ?? process.pid, Date.now()).groups.filter(
    (g) => g.kind === 'terminal' && g.spaceId === spaceId,
  );
  const markedPids = new Set(marked.flatMap((g) => g.processes.map((p) => p.pid)));
  const shells = terminalShells(source, t);
  const folders = folder ? await (deps.cwd ?? lsofCwd)(shells.map((s) => s.pid)) : new Map<number, string>();
  const out: ProcessEntry[][] = [];
  const taken = new Set<number>();
  for (const shell of shells) {
    const members = t.descendants(shell);
    const cwd = folders.get(shell.pid);
    const ours =
      source.details(shell.pid)?.env.STRUKT_SPACE_ID === spaceId ||
      members.some((m) => markedPids.has(m.pid)) ||
      (folder !== null && cwd !== undefined && inside(folder, cwd));
    if (!ours) continue;
    for (const m of members) taken.add(m.pid);
    out.push(members);
  }
  // Marked processes outside the terminal host (one that left its shell, a host from before).
  const byPid = new Map(t.list.map((p) => [p.pid, p]));
  for (const g of marked) {
    const rest = g.processes.filter((p) => !taken.has(p.pid)).flatMap((p) => byPid.get(p.pid) ?? []);
    if (rest.length) out.push(rest);
  }
  return out;
}

/**
 * Stops a space's terminals and what runs in them: a hang-up first, as when you close a
 * terminal, then a kill for anything still there after the grace time. Only processes that are
 * still the ones found (same pid and start) are signaled. Resolves with how many it stopped.
 */
export async function stopSpaceTerminals(
  spaceId: string,
  folder: string | null,
  deps: TerminalDeps = {},
): Promise<number> {
  const source = deps.source ?? nativeProcessSource();
  const signal = deps.signal ?? ((pid, sig) => process.kill(pid, sig));
  const terminals = await spaceTerminals(spaceId, folder, { ...deps, source });
  if (!terminals.length) return 0;
  const send = (pid: number, sig: NodeJS.Signals) => {
    try {
      signal(pid, sig);
    } catch {
      // Already gone.
    }
  };
  const members = terminals.flat();
  for (const p of members) send(p.pid, 'SIGHUP');
  const end = Date.now() + (deps.graceMs ?? TERMINAL_STOP_GRACE_MS);
  const alive = () => {
    const live = new Map(source.list().map((p) => [p.pid, Math.round(p.startMs)]));
    return members.filter((p) => live.get(p.pid) === Math.round(p.startMs));
  };
  while (Date.now() < end && alive().length) await new Promise((r) => setTimeout(r, 100));
  for (const p of alive()) send(p.pid, 'SIGKILL');
  return terminals.length;
}

/** Stops a space's terminals, logging what happened. Never throws. */
export function stopTerminalsOf(
  spaceId: string,
  folder: string | null,
  log: Logger,
  deps: TerminalDeps = {},
): Promise<void> {
  return stopSpaceTerminals(spaceId, folder, deps).then(
    (stopped) => {
      if (stopped) log.info({ spaceId, stopped }, "stopped the space's terminals");
    },
    (err: unknown) => log.warn({ err, spaceId }, "could not stop the space's terminals"),
  );
}
