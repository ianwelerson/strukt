import { chmodSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import type { TerminalChunk, TerminalControl, TerminalInfo } from '@strukt/api';
import type { ProcessTag } from '@strukt/governor';
import type { Logger } from '@strukt/shared';
import { stopSpaceTerminals } from './terminals';

/**
 * A space's terminals (ADR 0064): shells the engine starts as you in the space's folder, with
 * its port and markers, outside the agent's sandbox. The window draws them in the space's
 * terminal dock and attaches to their output; they keep running when the window closes and stop
 * when the space is archived or the engine stops.
 */

/** The part of node-pty's terminal the engine uses. */
export interface Pty {
  readonly pid: number;
  /** The program in the foreground: the shell itself while it waits for a command. */
  readonly process: string;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export type SpawnPty = (
  file: string,
  args: string[],
  options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> },
) => Pty;

/** Output kept per terminal, replayed when a window attaches (older output scrolls away). */
export const TERMINAL_BUFFER_CHARS = 512 * 1024;
/** How long a closed terminal's programs get to end after the hang-up before they are killed. */
export const TERMINAL_CLOSE_GRACE_MS = 2_000;
/** Terminals one space may have open. */
export const TERMINALS_PER_SPACE = 12;

export interface OpenTerminal {
  cwd: string;
  /** The space's variables: its port and markers, on top of your login shell's. */
  env: Record<string, string>;
  cols: number;
  rows: number;
  /** A program to run instead of your shell (Take over runs the agent's session). */
  command?: string[];
  title?: string;
}

export interface PtyManager {
  list(spaceId: string): TerminalInfo[];
  get(id: string): TerminalInfo | null;
  open(spaceId: string, input: OpenTerminal): TerminalInfo;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  /** Hangs the terminal up, then kills what is left after the grace time. */
  close(id: string): Promise<void>;
  /** Closes every terminal of the space. Resolves with how many there were. */
  closeSpace(spaceId: string): Promise<number>;
  closeAll(): Promise<void>;
  /** Output from `from` on, then each new chunk until the terminal ends. Returns the stop. */
  attach(id: string, from: number, listener: (chunk: TerminalChunk) => void): () => void;
  /** Each running shell's pid with its space: the governor counts what runs there. */
  tagged(): ReadonlyMap<number, ProcessTag>;
}

interface Term {
  info: Omit<TerminalInfo, 'running'>;
  pty: Pty;
  shell: string;
  /** Kept output and the offset of its first character. */
  buffer: string;
  start: number;
  end: number;
  listeners: Set<(chunk: TerminalChunk) => void>;
  exited: Promise<void>;
  done: boolean;
}

/**
 * Loads node-pty. Its prebuilt spawn-helper ships without the execute bit, which macOS needs to
 * start a shell through it, so the bit is set first when it is missing.
 */
export function loadNodePty(): SpawnPty {
  const require = createRequire(import.meta.url);
  const main = require.resolve('node-pty');
  const root = dirname(dirname(main));
  for (const helper of [
    join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
    join(root, 'build', 'Release', 'spawn-helper'),
  ]) {
    try {
      if (existsSync(helper) && !(statSync(helper).mode & 0o111)) chmodSync(helper, 0o755);
    } catch {
      // A read-only install (a signed app) ships it executable already.
    }
  }
  const pty = require('node-pty') as { spawn: SpawnPty };
  return (file, args, options) => pty.spawn(file, args, options);
}

/** Variables a terminal never inherits from the engine: Electron's, Node's and one window's. */
const DROP =
  /^(ELECTRON_|NODE_OPTIONS$|NODE_CHANNEL|VSCODE_|TERM_SESSION_ID$|TERM_PROGRAM|ITERM_|PWD$|OLDPWD$|SHLVL$|_$)/;

/** A terminal's environment: the engine's, your login shell's, the space's, and the terminal's own. */
export function terminalEnv(
  engine: NodeJS.ProcessEnv,
  login: Readonly<Record<string, string>> | null,
  space: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...engine, ...login }))
    if (v !== undefined && !DROP.test(k)) env[k] = v;
  return {
    ...env,
    ...space,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'Strukt',
    LANG: env.LANG ?? 'en_US.UTF-8',
  };
}

export function createPtyManager(options: {
  log: Logger;
  spawn: SpawnPty;
  /** Your login shell (`$SHELL`), else zsh. */
  shell?: () => string;
  graceMs?: number;
  now?: () => number;
}): PtyManager {
  const terms = new Map<string, Term>();
  const counts = new Map<string, number>();
  const now = options.now ?? Date.now;
  const shellPath = options.shell ?? (() => process.env.SHELL || '/bin/zsh');

  const running = (t: Term): string | null => {
    if (t.done) return null;
    let fg: string;
    try {
      fg = t.pty.process;
    } catch {
      return null;
    }
    return fg && basename(fg) !== t.shell && fg !== t.shell ? basename(fg) : null;
  };
  const view = (t: Term): TerminalInfo => ({ ...t.info, running: running(t) });

  const emit = (t: Term, chunk: TerminalChunk) => {
    for (const l of t.listeners) {
      try {
        l(chunk);
      } catch {
        // A listener's error never stops the terminal.
      }
    }
  };

  const find = (id: string): Term => {
    const t = terms.get(id);
    if (!t) throw new Error('That terminal is no longer open.');
    return t;
  };

  async function close(id: string): Promise<void> {
    const t = terms.get(id);
    if (!t) return;
    if (!t.done) {
      try {
        t.pty.kill('SIGHUP');
      } catch {
        // Already gone.
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        t.exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, options.graceMs ?? TERMINAL_CLOSE_GRACE_MS);
        }),
      ]);
      clearTimeout(timer);
      if (!t.done) {
        // What still runs there: the shell's process group and its own.
        for (const target of [-t.info.pid, t.info.pid]) {
          try {
            process.kill(target, 'SIGKILL');
          } catch {
            // Already gone.
          }
        }
      }
    }
    terms.delete(id);
  }

  return {
    list: (spaceId) => [...terms.values()].filter((t) => t.info.spaceId === spaceId && !t.done).map(view),
    get: (id) => {
      const t = terms.get(id);
      return t && !t.done ? view(t) : null;
    },
    open(spaceId, input) {
      const open = [...terms.values()].filter((t) => t.info.spaceId === spaceId && !t.done);
      if (open.length >= TERMINALS_PER_SPACE)
        throw new Error(`A space can have ${TERMINALS_PER_SPACE} terminals. Close one first.`);
      const shell = shellPath();
      const [file, ...args] = input.command?.length ? input.command : [shell, '-l'];
      const n = (counts.get(spaceId) ?? 0) + 1;
      counts.set(spaceId, n);
      const pty = options.spawn(file!, args, {
        name: 'xterm-256color',
        cols: Math.max(2, Math.floor(input.cols)),
        rows: Math.max(1, Math.floor(input.rows)),
        cwd: input.cwd,
        env: input.env,
      });
      const id = `term_${spaceId}_${n}_${pty.pid}`;
      let resolveExit!: () => void;
      const t: Term = {
        info: {
          id,
          spaceId,
          title: input.title ?? basename(file!),
          pid: pty.pid,
          startedAt: now(),
        },
        pty,
        shell: basename(file!),
        buffer: '',
        start: 0,
        end: 0,
        listeners: new Set(),
        exited: new Promise((resolve) => {
          resolveExit = resolve;
        }),
        done: false,
      };
      pty.onData((data) => {
        t.buffer += data;
        t.end += data.length;
        if (t.buffer.length > TERMINAL_BUFFER_CHARS) {
          const cut = t.buffer.length - TERMINAL_BUFFER_CHARS;
          t.buffer = t.buffer.slice(cut);
          t.start += cut;
        }
        emit(t, { offset: t.end - data.length, data });
      });
      pty.onExit(({ exitCode }) => {
        t.done = true;
        emit(t, { exit: exitCode });
        t.listeners.clear();
        terms.delete(id);
        resolveExit();
      });
      terms.set(id, t);
      options.log.info({ spaceId, id, pid: pty.pid }, 'terminal opened');
      return view(t);
    },
    write(id, data) {
      const t = find(id);
      if (!t.done) t.pty.write(data);
    },
    resize(id, cols, rows) {
      const t = find(id);
      if (t.done) return;
      try {
        t.pty.resize(Math.max(2, Math.floor(cols)), Math.max(1, Math.floor(rows)));
      } catch {
        // It ended as the window resized.
      }
    },
    close,
    async closeSpace(spaceId) {
      const ids = [...terms.values()].filter((t) => t.info.spaceId === spaceId).map((t) => t.info.id);
      await Promise.all(ids.map(close));
      return ids.length;
    },
    async closeAll() {
      await Promise.all([...terms.keys()].map(close));
    },
    attach(id, from, listener) {
      const t = find(id);
      const at = Math.max(from, t.start);
      if (at < t.end) listener({ offset: at, data: t.buffer.slice(at - t.start) });
      if (t.done) {
        listener({ exit: null });
        return () => {};
      }
      t.listeners.add(listener);
      return () => t.listeners.delete(listener);
    },
    tagged() {
      const out = new Map<number, ProcessTag>();
      for (const t of terms.values())
        if (!t.done) out.set(t.info.pid, { space: t.info.spaceId, process: 'terminal' });
      return out;
    },
  };
}

/**
 * The API's terminal control: the engine's terminals, and Stop terminals also ends terminals an
 * editor from before ADR 0064 started in the space.
 */
export function terminalControl(
  ptys: PtyManager,
  legacyStop: (spaceId: string, folder: string | null) => Promise<number> = (spaceId, folder) =>
    process.platform === 'darwin' ? stopSpaceTerminals(spaceId, folder) : Promise.resolve(0),
): TerminalControl {
  return {
    async stop(spaceId, folder) {
      const [ours, older] = await Promise.all([
        ptys.closeSpace(spaceId),
        legacyStop(spaceId, folder).catch(() => 0),
      ]);
      return ours + older;
    },
    list: (spaceId) => ptys.list(spaceId),
    get: (id) => ptys.get(id),
    open: (spaceId, input) => ptys.open(spaceId, input),
    write: (id, data) => ptys.write(id, data),
    resize: (id, cols, rows) => ptys.resize(id, cols, rows),
    close: (id) => ptys.close(id),
    attach: (id, from, listener) => ptys.attach(id, from, listener),
  };
}
