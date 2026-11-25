/**
 * One code run (ADR 0061): starts the sandboxed child, answers the calls its code makes and
 * gives back what it returned, what it logged and each call it made. The engine holds the MCP
 * connections and their secrets; the child holds nothing but the code and the names.
 */
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { RUNNER_SOURCE } from './runnerSource';
import { describeTarget, searchTools, type CatalogTool, type CodeCatalog } from './catalog';

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

export interface CodeRunLimits {
  /** The whole run, not counting time spent waiting for your answer on a card. */
  timeoutMs: number;
  /** The code's first, synchronous part (a loop that never awaits). */
  syncTimeoutMs: number;
  /** Tool calls one run may make. */
  maxCalls: number;
  /** Characters of the result the agent gets back; the rest is cut with a note. */
  maxResultChars: number;
  /** Characters of console output kept. */
  maxLogChars: number;
  /** The child's JavaScript heap. */
  memoryMb: number;
}

export const DEFAULT_CODE_LIMITS: CodeRunLimits = {
  timeoutMs: 120_000,
  syncTimeoutMs: 2_000,
  maxCalls: 100,
  maxResultChars: 40_000,
  maxLogChars: 10_000,
  memoryMb: 256,
};

/** How a call is answered: the engine's requirement, the host and the call record. */
export interface CodeCallContext {
  signal: AbortSignal;
  /** Wraps a wait on you (an approval card): that time doesn't count toward the timeout. */
  waitFor<T>(promise: Promise<T>): Promise<T>;
}

export type CodeCall = (
  tool: CatalogTool,
  args: Record<string, unknown>,
  ctx: CodeCallContext,
) => Promise<unknown>;

export interface CodeCallRecord {
  path: string;
  ok: boolean;
  ms: number;
  /** Refused by the requirement or by you, before anything ran. */
  refused?: boolean;
  error?: string;
}

export type CodeRunOutcome = 'ok' | 'error' | 'timeout' | 'stopped' | 'sandbox_failed' | 'crashed';

export interface CodeRunResult {
  outcome: CodeRunOutcome;
  /** The returned value as JSON text (cut to `maxResultChars`); absent for `undefined`. */
  value?: string;
  error?: string;
  logs: string;
  calls: CodeCallRecord[];
  /** The whole run. */
  ms: number;
  /** From spawning the child to its first message. */
  startMs: number;
  /** Time spent waiting for your answer on cards. */
  waitMs: number;
  /** The result was longer than the limit and was cut. */
  cut: boolean;
}

/** How the child is started: the real one, or a test's. */
export type SpawnRunner = (
  command: string,
  args: string[],
  env: Record<string, string>,
) => ChildProcessWithoutNullStreams;

export interface RunCodeOptions {
  catalog: CodeCatalog;
  call: CodeCall;
  signal?: AbortSignal;
  limits?: Partial<CodeRunLimits>;
  /**
   * Run under the macOS sandbox (no network, no writes, no reading your files). Default: on
   * wherever `sandbox-exec` exists. Off only in tests on other systems.
   */
  sandbox?: boolean;
  /** Strukt's own Node (default `process.execPath`). */
  execPath?: string;
  spawn?: SpawnRunner;
  now?: () => number;
}

/** The folders the child's own program lives in: the whole app bundle, or Node's install. */
export function programRoots(execPath: string): string[] {
  let real = execPath;
  try {
    real = realpathSync(execPath);
  } catch {
    // A path that doesn't resolve stays as given.
  }
  const roots = new Set<string>();
  for (const p of [execPath, real]) {
    const app = p.indexOf('.app/');
    roots.add(app >= 0 ? p.slice(0, app + 4) : path.dirname(path.dirname(p)));
  }
  return [...roots];
}

const quote = (p: string) => JSON.stringify(p);

/**
 * The child's Seatbelt profile. Everything the system allows by default stays (Node needs mach
 * and sysctl lookups to start), then: no network at all, no writes but /dev/null, no program but
 * Strukt's own Node, and file contents only from the system, Node's or the app's own folder and
 * Homebrew's libraries. Your home folder, temp folders, volumes and Strukt's data stay closed.
 */
export function codeSandboxProfile(execPath: string): string {
  const reads = [
    ...programRoots(execPath).map((r) => `(subpath ${quote(r)})`),
    '(literal "/")',
    '(subpath "/System")',
    '(subpath "/usr/lib")',
    '(subpath "/usr/share")',
    '(subpath "/private/etc")',
    '(subpath "/dev")',
    '(subpath "/opt/homebrew/opt")',
    '(subpath "/opt/homebrew/Cellar")',
    '(subpath "/usr/local/opt")',
    '(subpath "/usr/local/Cellar")',
  ];
  const execs = [...new Set([execPath, safeReal(execPath)])];
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    '(allow file-write-data (literal "/dev/null"))',
    '(deny process-exec)',
    `(allow process-exec ${execs.map((e) => `(literal ${quote(e)})`).join(' ')})`,
    '(deny file-read-data)',
    `(allow file-read-data ${reads.join(' ')})`,
    '',
  ].join('\n');
}

function safeReal(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

export const codeSandboxAvailable = () => process.platform === 'darwin' && existsSync(SANDBOX_EXEC);

const defaultSpawn: SpawnRunner = (command, args, env) =>
  nodeSpawn(command, args, { cwd: '/', env, stdio: ['pipe', 'pipe', 'pipe'] });

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** An error a call gives the code: the requirement's or your refusal says so. */
export class CodeCallRefused extends Error {
  constructor(text: string) {
    super(text);
    this.name = 'CodeCallRefused';
  }
}

/** Runs `code` (an async function's body) against the catalog's tools. Never throws. */
export async function runCode(code: string, options: RunCodeOptions): Promise<CodeRunResult> {
  const limits = { ...DEFAULT_CODE_LIMITS, ...options.limits };
  const now = options.now ?? Date.now;
  const execPath = options.execPath ?? process.execPath;
  const sandbox = options.sandbox ?? codeSandboxAvailable();
  const started = now();
  const calls: CodeCallRecord[] = [];
  let logs = '';
  let waitMs = 0;
  let waiting = 0;
  let startMs = 0;
  const stop = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;

  const nodeArgs = [`--max-old-space-size=${limits.memoryMb}`, '-e', RUNNER_SOURCE];
  const env: Record<string, string> = {
    // Strukt's own process: the governor leaves it alone (ADR 0005). Nothing else is passed on.
    STRUKT_PROCESS: 'strukt',
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  };
  const [command, args] = sandbox
    ? [SANDBOX_EXEC, ['-p', codeSandboxProfile(execPath), execPath, ...nodeArgs]]
    : [execPath, nodeArgs];

  let child: ChildProcessWithoutNullStreams;
  try {
    child = (options.spawn ?? defaultSpawn)(command, args, env);
  } catch (error) {
    return {
      outcome: 'sandbox_failed',
      error: `The code sandbox didn't start: ${message(error)}`,
      logs,
      calls,
      ms: now() - started,
      startMs: 0,
      waitMs: 0,
      cut: false,
    };
  }

  return new Promise<CodeRunResult>((resolve) => {
    let ready = false;
    let settled = false;
    let stderr = '';
    let buffer = '';
    let timer: NodeJS.Timeout | undefined;
    let deadline = started + limits.timeoutMs;

    const finish = (
      r: Omit<CodeRunResult, 'logs' | 'calls' | 'ms' | 'startMs' | 'waitMs' | 'cut'> & { cut?: boolean },
    ) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      stop.abort();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      resolve({ cut: false, ...r, logs, calls, ms: now() - started, startMs, waitMs });
    };

    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(
        () => {
          if (waiting > 0) return arm();
          if (now() >= deadline)
            return finish({
              outcome: 'timeout',
              error: `The code ran longer than ${Math.round(limits.timeoutMs / 1000)} s and was stopped.`,
            });
          arm();
        },
        Math.max(50, Math.min(1000, deadline - now())),
      );
    };
    arm();

    const onAbort = () => finish({ outcome: 'stopped', error: 'The run was stopped.' });
    if (options.signal?.aborted) return onAbort();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const waitFor = async <T>(promise: Promise<T>): Promise<T> => {
      waiting++;
      const from = now();
      try {
        return await promise;
      } finally {
        waiting--;
        const spent = now() - from;
        waitMs += spent;
        deadline += spent;
      }
    };

    const send = (m: Record<string, unknown>) => {
      if (!settled && child.stdin.writable) child.stdin.write(`${JSON.stringify(m)}\n`);
    };

    const answer = async (seq: number, target: string, argsJson: string) => {
      const reply = (ok: boolean, value?: unknown, error?: string) =>
        send(
          ok
            ? {
                t: 'result',
                seq,
                ok: true,
                ...(value === undefined
                  ? {}
                  : { value: typeof value === 'string' ? value : JSON.stringify(value) }),
              }
            : { t: 'result', seq, ok: false, error },
        );
      let args: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(argsJson);
        args =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
      } catch {
        return reply(false, undefined, "The input isn't JSON.");
      }
      // The two helpers read the catalog; nothing leaves the engine.
      if (target === '$search')
        return reply(
          true,
          JSON.stringify(searchTools(options.catalog, String(args.query ?? ''), Number(args.limit) || 10)),
        );
      if (target === '$describe') {
        const text = describeTarget(options.catalog, String(args.target ?? ''));
        return text === null
          ? reply(
              false,
              undefined,
              `There is no server or tool called ${String(args.target)}. strukt.search finds tools by words.`,
            )
          : reply(true, JSON.stringify(text));
      }
      const tool = options.catalog.byPath.get(target);
      if (!tool)
        return reply(false, undefined, `There is no tool ${target}. strukt.search finds tools by words.`);
      if (calls.length >= limits.maxCalls)
        return reply(
          false,
          undefined,
          `This run already made ${limits.maxCalls} calls, the most one run may make.`,
        );
      const record: CodeCallRecord = { path: target, ok: false, ms: 0 };
      calls.push(record);
      const from = now();
      try {
        const value = await options.call(tool, args, { signal, waitFor });
        record.ok = true;
        reply(true, value === undefined ? undefined : JSON.stringify(value));
      } catch (error) {
        record.error = clip(message(error), 300);
        if (error instanceof CodeCallRefused) record.refused = true;
        reply(false, undefined, message(error));
      } finally {
        record.ms = now() - from;
      }
    };

    const onMessage = (m: Record<string, unknown>) => {
      switch (m.t) {
        case 'ready':
          ready = true;
          startMs = now() - started;
          send({ t: 'run', code, spec: specOf(options.catalog), syncTimeoutMs: limits.syncTimeoutMs });
          return;
        case 'call':
          void answer(Number(m.seq), String(m.path), String(m.args ?? '{}'));
          return;
        case 'log':
          if (logs.length < limits.maxLogChars) logs = clip(`${logs}${String(m.text)}\n`, limits.maxLogChars);
          return;
        case 'done': {
          if (m.ok !== true)
            return finish({ outcome: 'error', error: cleanStack(String(m.error ?? 'The code failed.')) });
          const value = typeof m.value === 'string' ? m.value : undefined;
          if (value !== undefined && value.length > limits.maxResultChars)
            return finish({ outcome: 'ok', value: value.slice(0, limits.maxResultChars), cut: true });
          return finish({ outcome: 'ok', ...(value !== undefined ? { value } : {}) });
        }
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      // A child that floods its output without a newline is cut off.
      if (buffer.length > 4 * limits.maxResultChars + 1_000_000)
        return finish({ outcome: 'crashed', error: 'The code sandbox sent too much at once.' });
      let i: number;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        if (!line) continue;
        try {
          onMessage(JSON.parse(line) as Record<string, unknown>);
        } catch {
          // Not one of the runner's lines: ignored.
        }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 4000) stderr += chunk;
    });
    child.stdin.on('error', () => {});
    child.on('error', (error) =>
      finish({ outcome: 'sandbox_failed', error: `The code sandbox didn't start: ${message(error)}` }),
    );
    child.on('exit', (exitCode, exitSignal) => {
      const how = exitSignal ?? `exit ${exitCode}`;
      const tail = stderr.trim() ? `: ${clip(stderr.trim(), 300)}` : '';
      if (!ready)
        return finish({ outcome: 'sandbox_failed', error: `The code sandbox didn't start (${how})${tail}` });
      // Out of memory shows as an abort; anything else is a crash.
      const oom = /heap out of memory|Allocation failed/i.test(stderr);
      finish({
        outcome: 'crashed',
        error: oom
          ? `The code used more than ${limits.memoryMb} MB and was stopped.`
          : `The code sandbox stopped (${how})${tail}`,
      });
    });
  });
}

/** What the child needs to build its namespaces: each server's name and its tools' names. */
function specOf(catalog: CodeCatalog): Record<string, string[]> {
  return Object.fromEntries(catalog.servers.map((s) => [s.ident, s.tools.map((t) => t.ident)]));
}

/** A stack from the code, without the runner's own frames. */
function cleanStack(stack: string): string {
  return stack
    .split('\n')
    .filter((l) => !/node:|strukt\.js|\[eval\]|evalmachine/.test(l))
    .join('\n')
    .slice(0, 2000);
}
