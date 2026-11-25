import { spawn } from 'node:child_process';

/**
 * Runs a program (never a shell) for a clone or a starter, keeping its output as plain lines
 * to show you. Strukt never reads meaning into these lines: success is the exit code and what
 * is on disk afterwards. Input is closed, so a program that asks a question gets no answer
 * and usually stops by itself; one that keeps waiting is stopped after `idleMs` of silence.
 */

/** Colors, cursor moves and other terminal codes, taken out before a line is kept. */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export const plainText = (text: string): string =>
  // eslint-disable-next-line no-control-regex
  text.replace(ANSI, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

export interface RunOutcome {
  code: number | null;
  /** Stopped after `idleMs` with no output. */
  idle: boolean;
  /** Stopped after `timeoutMs`. */
  timedOut: boolean;
  /** Stopped by `stop()`. */
  stopped: boolean;
  /** The program couldn't start (not installed). */
  missing: boolean;
}

export interface Running {
  done: Promise<RunOutcome>;
  stop(): void;
}

export type Runner = (
  file: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    onLine: (line: string) => void;
    idleMs?: number;
    timeoutMs?: number;
  },
) => Running;

const MAX_LINE = 400;

export const runProgram: Runner = (file, args, options) => {
  const child = spawn(file, [...args], {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let idle = false;
  let timedOut = false;
  let stopped = false;
  let missing = false;
  let idleTimer: NodeJS.Timeout | undefined;
  const kill = () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 3000).unref();
  };
  const touch = () => {
    if (!options.idleMs) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idle = true;
      kill();
    }, options.idleMs);
  };
  const total = options.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        kill();
      }, options.timeoutMs)
    : undefined;
  // A line ends at \n; a \r without \n redraws the same line (progress), so the last draw wins.
  const reader = () => {
    let pending = '';
    return (chunk: Buffer) => {
      touch();
      pending += chunk.toString('utf8');
      const parts = pending.split('\n');
      pending = parts.pop() ?? '';
      for (const part of parts) {
        const line = plainText(part.split('\r').filter(Boolean).at(-1) ?? '').trimEnd();
        if (line) options.onLine(line.slice(0, MAX_LINE));
      }
      const drawn = plainText(pending.split('\r').filter(Boolean).at(-1) ?? '');
      if (pending.includes('\r') && drawn.trim()) {
        options.onLine(`\r${drawn.trimEnd().slice(0, MAX_LINE)}`);
        pending = '';
      }
    };
  };
  child.stdout.on('data', reader());
  child.stderr.on('data', reader());
  touch();
  const done = new Promise<RunOutcome>((resolve) => {
    child.on('error', () => {
      missing = true;
    });
    child.on('close', (code) => {
      clearTimeout(idleTimer);
      clearTimeout(total);
      resolve({ code, idle, timedOut, stopped, missing });
    });
  });
  return {
    done,
    stop() {
      stopped = true;
      kill();
    },
  };
};

/** Lines kept for one run: a progress line (starting with \r) replaces the line before it. */
export function keepLine(lines: string[], line: string, max = 400): void {
  if (line.startsWith('\r')) {
    const text = line.slice(1);
    if (lines.length && lines.at(-1)!.startsWith('\u200b')) lines[lines.length - 1] = `\u200b${text}`;
    else lines.push(`\u200b${text}`);
  } else {
    if (lines.length && lines.at(-1)!.startsWith('\u200b')) lines[lines.length - 1] = lines.at(-1)!.slice(1);
    lines.push(line);
  }
  if (lines.length > max) lines.splice(0, lines.length - max);
}

/** The lines as you see them. */
export const shownLines = (lines: readonly string[]): string[] =>
  lines.map((l) => (l.startsWith('\u200b') ? l.slice(1) : l));

/**
 * `-c` settings and environment that give git the host's sign-in over https for one command.
 * The password stays in the environment of that one process, never in its arguments or a file.
 */
export function gitAuthArgs(auth: { username: string; password: string } | null | undefined): {
  args: string[];
  env: Record<string, string>;
} {
  if (!auth) return { args: [], env: {} };
  return {
    args: [
      '-c',
      'credential.helper=',
      '-c',
      'credential.helper=!f() { test "$1" = get || exit 0; echo "username=$STRUKT_GIT_USERNAME"; echo "password=$STRUKT_GIT_PASSWORD"; }; f',
    ],
    env: { STRUKT_GIT_USERNAME: auth.username, STRUKT_GIT_PASSWORD: auth.password },
  };
}

/** Quotes one argument for a shell script shown in Terminal. */
export const shellQuote = (arg: string): string =>
  /^[A-Za-z0-9@%_+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
