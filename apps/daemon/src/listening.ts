import { execFile } from 'node:child_process';
import type { ListeningControl, RunControl } from '@strukt/api';
import { parseLsofListeners, spaceListening, type Listener, type SpaceListening } from '@strukt/core';
import type { ProcessEntry } from '@strukt/native-darwin';
import type { PtyManager } from './pty';

/**
 * What a space listens on (D34.1): the TCP ports held by its processes and the URLs its Run
 * command and terminals printed. A space's processes are its Run command, its terminals, what
 * the governor counts for it (dev servers its agent started) and everything those started.
 */
export interface ListeningDeps {
  run: Pick<RunControl, 'status'>;
  ptys: Pick<PtyManager, 'list' | 'attach'> | null;
  /** The space's first port, or null. */
  portStart: (spaceId: string) => number | null;
  /** This Mac's processes (pid and parent), to follow what the space started. */
  processes: () => Pick<ProcessEntry, 'pid' | 'ppid'>[];
  /** Pids the governor counts for the space (its agent's commands). */
  governed?: (spaceId: string) => number[];
  /** Every listening TCP socket you own (`lsof` by default). */
  listeners?: () => Promise<Listener[]>;
  now?: () => number;
}

/** Output scanned per terminal: the newest part, where a dev server's banner is. */
export const LISTENING_SCAN_CHARS = 64 * 1024;

/** Your listening TCP sockets, from `lsof`. */
export function lsofListeners(): Promise<Listener[]> {
  return new Promise((resolve) => {
    execFile(
      '/usr/sbin/lsof',
      ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'],
      { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
      // lsof exits 1 when it finds nothing; what it printed still counts.
      (_error, stdout) => resolve(parseLsofListeners(String(stdout ?? ''))),
    );
  });
}

/** A terminal's kept output, read once without staying attached. */
function terminalText(ptys: Pick<PtyManager, 'attach'>, id: string): string {
  let text = '';
  try {
    const stop = ptys.attach(id, 0, (chunk) => {
      if ('data' in chunk) text += chunk.data;
    });
    stop();
  } catch {
    // It closed meanwhile.
  }
  return text.slice(-LISTENING_SCAN_CHARS);
}

export function createListening(deps: ListeningDeps): ListeningControl {
  const listeners = deps.listeners ?? lsofListeners;
  const now = deps.now ?? Date.now;
  return {
    async listening(spaceId: string): Promise<SpaceListening> {
      const run = deps.run.status(spaceId);
      const terminals = deps.ptys?.list(spaceId) ?? [];
      const roots = [
        ...(run.pid ? [run.pid] : []),
        ...terminals.map((t) => t.pid),
        ...(deps.governed?.(spaceId) ?? []),
      ];
      const pids = new Set<number>();
      if (roots.length) {
        const children = new Map<number, number[]>();
        for (const p of deps.processes())
          if (p.pid !== p.ppid) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid]);
        const stack = [...roots];
        while (stack.length && pids.size < 10_000) {
          const pid = stack.pop()!;
          if (pids.has(pid)) continue;
          pids.add(pid);
          stack.push(...(children.get(pid) ?? []));
        }
      }
      const printed = [
        { source: 'run' as const, text: run.lines.map((l) => l.text).join('\n') },
        ...(deps.ptys
          ? terminals.map((t) => ({ source: 'terminal' as const, text: terminalText(deps.ptys!, t.id) }))
          : []),
      ];
      return spaceListening({
        spaceId,
        portStart: deps.portStart(spaceId),
        pids,
        listeners: await listeners(),
        printed,
        now: now(),
      });
    },
  };
}
