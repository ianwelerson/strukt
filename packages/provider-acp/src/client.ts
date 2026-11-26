/**
 * Strukt as the ACP client (D26.3): the file system and terminal methods. The agent's file reads
 * and writes and its commands run here, through the session's tool permit (the guard, and an
 * approval card when it asks) and, for commands, under the session's sandbox. Each terminal runs
 * in a process group of its own, stopped when it is killed or released, or when the session ends.
 */
import { killGroup, type ToolCall, type ToolPermit } from '@strukt/providers';
import type {
  CreateTerminalRequest,
  ReadTextFileRequest,
  TerminalExitStatus,
  TerminalOutputResponse,
  WriteTextFileRequest,
} from '@agentclientprotocol/sdk/unstable';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { commandText } from './permit';

/** Where macOS keeps `sandbox-exec`. */
export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** Released terminals whose output is kept for the tool calls that show it. */
const RELEASED_KEPT = 20;

/** Output a terminal keeps when the agent sets no limit. */
export const DEFAULT_OUTPUT_LIMIT = 1_000_000;

export interface ClientContext {
  /** The session's folder. Relative paths aren't accepted. */
  cwd: string;
  permit?: ToolPermit;
  readOnly: boolean;
  /** The environment commands start with (no secrets). */
  env: Readonly<Record<string, string>>;
  /** The session's Seatbelt profile: every command runs under it. */
  sandboxProfile?: string;
  /** Commands you already allowed on a permission card this turn: they don't ask again. */
  allowed: Set<string>;
  signal: AbortSignal;
}

const refuse = (message: string) => new RequestError(-32001, message);

const inside = (file: string, root: string) => {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Runs a call through the permit: deny refuses with the guard's reason, ask shows a card and waits.
 * Without a permit, only calls inside the session's folder run, and never a command.
 */
async function check(ctx: ClientContext, call: ToolCall, file?: string): Promise<void> {
  if (!ctx.permit) {
    if (call.tool === 'Bash') throw refuse('Strukt can’t check commands in this session.');
    if (file && !inside(file, ctx.cwd)) throw refuse('Strukt only allows files in this session’s folder.');
    return;
  }
  let verdict;
  try {
    verdict = ctx.permit.check(call);
  } catch {
    throw refuse('Strukt could not check this call.');
  }
  if (verdict.decision === 'deny') throw refuse(verdict.reason);
  if (verdict.decision === 'allow') return;
  const command = call.tool === 'Bash' ? String(call.input.command) : null;
  if (command && ctx.allowed.delete(command)) return;
  const answer = await ctx.permit.approve(call, verdict.reason, ctx.signal);
  if (!answer.allow) throw refuse(answer.message ?? 'You didn’t allow this. Find another way or ask.');
}

/**
 * Opens the file the check approved, and only that file: never through a link at its own name, and
 * refused when, once open, its real path is not one the same check allows. The agent runs in a
 * sandbox and this runs outside it, so a link swapped in after the check must not lead elsewhere.
 */
async function openChecked(
  ctx: ClientContext,
  tool: 'Read' | 'Write',
  file: string,
  flags: number,
): Promise<FileHandle> {
  const handle = await open(file, flags | constants.O_NOFOLLOW, 0o644);
  try {
    const real = await realpath(file);
    const [opened, there] = await Promise.all([handle.stat(), lstat(real)]);
    if (opened.ino !== there.ino || opened.dev !== there.dev)
      throw refuse('The file changed while Strukt opened it.');
    if (real !== file) {
      if (!ctx.permit) {
        if (!inside(real, ctx.cwd)) throw refuse('Strukt only allows files in this session’s folder.');
      } else {
        const verdict = ctx.permit.check({ tool, input: { file_path: real }, id: `acp-${randomUUID()}` });
        if (verdict.decision !== 'allow')
          throw refuse(
            verdict.decision === 'deny' ? verdict.reason : `${file} leads to ${real}. Use that path.`,
          );
      }
    }
    return handle;
  } catch (e) {
    await handle.close();
    throw e;
  }
}

const absolute = (p: string) => {
  if (!path.isAbsolute(p)) throw RequestError.invalidParams(undefined, 'Paths must be absolute.');
  return path.resolve(p);
};

/** `fs/read_text_file`: the file through the permit, from `line` (1-based) for `limit` lines. */
export async function readTextFile(
  ctx: ClientContext,
  req: ReadTextFileRequest,
): Promise<{ content: string }> {
  const file = absolute(req.path);
  await check(ctx, { tool: 'Read', input: { file_path: file }, id: `acp-${randomUUID()}` }, file);
  let handle: FileHandle;
  try {
    handle = await openChecked(ctx, 'Read', file, constants.O_RDONLY);
  } catch (e) {
    if (e instanceof RequestError) throw e;
    throw RequestError.invalidParams(undefined, `There is no file at ${file}.`);
  }
  let text: string;
  try {
    text = await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
  if (req.line == null && req.limit == null) return { content: text };
  const all = text.split('\n');
  const from = Math.max(0, (req.line ?? 1) - 1);
  const to = req.limit == null ? all.length : from + Math.max(0, req.limit);
  return { content: all.slice(from, to).join('\n') };
}

/** `fs/write_text_file`: never in a read-only session, and through the permit like Write. */
export async function writeTextFile(
  ctx: ClientContext,
  req: WriteTextFileRequest,
): Promise<Record<string, never>> {
  const file = absolute(req.path);
  if (ctx.readOnly) throw refuse('This session is read-only.');
  await check(
    ctx,
    { tool: 'Write', input: { file_path: file, content: req.content }, id: `acp-${randomUUID()}` },
    file,
  );
  await mkdir(path.dirname(file), { recursive: true });
  const handle = await openChecked(ctx, 'Write', file, constants.O_WRONLY | constants.O_CREAT);
  try {
    await handle.truncate(0);
    await handle.writeFile(req.content, 'utf8');
  } finally {
    await handle.close();
  }
  return {};
}

interface Term {
  child: ChildProcess;
  output: Buffer;
  truncated: boolean;
  limit: number;
  exit: TerminalExitStatus | null;
  exited: Promise<TerminalExitStatus>;
}

/** Keeps the last `limit` bytes, cut at a character boundary. */
function keepTail(buf: Buffer, limit: number): { buf: Buffer; cut: boolean } {
  if (buf.length <= limit) return { buf, cut: false };
  let start = buf.length - limit;
  // Skip UTF-8 continuation bytes so the text starts on a whole character.
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start++;
  return { buf: buf.subarray(start), cut: true };
}

/** The session's terminals: commands the agent runs through Strukt. */
export class Terminals {
  readonly #terms = new Map<string, Term>();
  /** The output of terminals the agent released, newest last, for a tool call that shows it after. */
  readonly #released = new Map<string, string>();
  constructor(private readonly ctx: ClientContext) {}

  /** `terminal/create`: checks the command, then starts it under the sandbox in its own group. */
  async create(req: CreateTerminalRequest): Promise<{ terminalId: string }> {
    if (this.ctx.readOnly) throw refuse('This session is read-only: it can’t run commands.');
    const args = req.args ?? [];
    const text = commandText(req.command, args);
    const cwd = req.cwd ? absolute(req.cwd) : this.ctx.cwd;
    await check(this.ctx, { tool: 'Bash', input: { command: text }, id: `acp-${randomUUID()}` });
    // A bare command line runs in a shell, the way agents write it.
    const [cmd, argv] = args.length ? [req.command, args] : ['/bin/sh', ['-c', req.command]];
    const [command, finalArgs] = this.ctx.sandboxProfile
      ? [SANDBOX_EXEC, ['-p', this.ctx.sandboxProfile, cmd, ...argv]]
      : [cmd, argv];
    const env = { ...this.ctx.env, ...Object.fromEntries((req.env ?? []).map((e) => [e.name, e.value])) };
    const child = spawn(command, finalArgs, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const term: Term = {
      child,
      output: Buffer.alloc(0),
      truncated: false,
      limit: req.outputByteLimit ?? DEFAULT_OUTPUT_LIMIT,
      exit: null,
      exited: Promise.resolve({}),
    };
    const add = (chunk: Buffer) => {
      const { buf, cut } = keepTail(Buffer.concat([term.output, chunk]), term.limit);
      term.output = buf;
      if (cut) term.truncated = true;
    };
    child.stdout!.on('data', add);
    child.stderr!.on('data', add);
    term.exited = new Promise((resolve) => {
      child.once('error', (e) => {
        add(Buffer.from(`${e.message}\n`));
        term.exit = { exitCode: 127, signal: null };
        resolve(term.exit);
      });
      child.once('close', (code, signal) => {
        term.exit = { exitCode: code, signal: signal ?? null };
        resolve(term.exit);
      });
    });
    const id = `term-${randomUUID()}`;
    this.#terms.set(id, term);
    return { terminalId: id };
  }

  #get(id: string): Term {
    const t = this.#terms.get(id);
    if (!t) throw RequestError.invalidParams(undefined, `No terminal ${id}.`);
    return t;
  }

  output(id: string): TerminalOutputResponse {
    const t = this.#get(id);
    return {
      output: t.output.toString('utf8'),
      truncated: t.truncated,
      ...(t.exit ? { exitStatus: t.exit } : {}),
    };
  }

  async waitForExit(id: string): Promise<TerminalExitStatus> {
    return this.#get(id).exited;
  }

  kill(id: string): Record<string, never> {
    const t = this.#get(id);
    if (!t.exit) killGroup(t.child.pid, 'SIGKILL');
    return {};
  }

  release(id: string): Record<string, never> {
    const t = this.#terms.get(id);
    if (t && !t.exit) killGroup(t.child.pid, 'SIGKILL');
    if (t) {
      this.#released.set(id, t.output.toString('utf8'));
      if (this.#released.size > RELEASED_KEPT) this.#released.delete(this.#released.keys().next().value!);
    }
    this.#terms.delete(id);
    return {};
  }

  /**
   * What a terminal printed so far, released or not, for a tool call whose content points at it.
   * Undefined for a terminal this session never had.
   */
  text(id: string): string | undefined {
    const t = this.#terms.get(id);
    return t ? t.output.toString('utf8') : this.#released.get(id);
  }

  /** Stops every terminal: the session ended. */
  closeAll(): void {
    for (const id of [...this.#terms.keys()]) this.release(id);
  }

  get size(): number {
    return this.#terms.size;
  }
}
