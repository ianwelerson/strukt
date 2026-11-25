import { execFile, spawn } from 'node:child_process';

export class GitError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly code: number | null,
    readonly stderr: string,
    /** What git printed before failing; some commands exit 1 to say "differs". */
    readonly stdout = '',
  ) {
    super(`git ${args[0] ?? ''} failed${code === null ? '' : ` (${code})`}: ${stderr.trim() || 'no output'}`);
    this.name = 'GitError';
  }
}

export interface RunOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** Text piped to git's stdin. */
  input?: string;
  timeoutMs?: number;
  /** Use `env` as the whole environment instead of adding it to the daemon's. */
  replaceEnv?: boolean;
}

/**
 * Overrides on every git Strukt runs. Worktrees are agent-writable, so their config must not
 * make Strukt run programs: no hooks (`/dev/null` holds none and can't be written) and no
 * fsmonitor. Command-line config wins over every config file.
 */
export const SAFE_GIT_CONFIG = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'] as const;

/** The daemon's environment without anything that steers git (GIT_DIR, GIT_SSH_COMMAND…). */
export function cleanGitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!/^GIT_/.test(k)) out[k] = v;
  return out;
}

/**
 * Runs git with an argument list. Never goes through a shell, so nothing in a branch name,
 * title or path can be interpreted as a command.
 */
export function git(args: readonly string[], opts: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...SAFE_GIT_CONFIG, ...args],
      {
        cwd: opts.cwd,
        env: {
          ...(opts.replaceEnv ? {} : cleanGitEnv()),
          ...opts.env,
          GIT_TERMINAL_PROMPT: '0',
          // Reads (status, diff) don't write the index back under index.lock: Strukt reads a
          // worktree while the agent works in it, and an agent's commit that met that lock
          // failed. Commands that change the index still take it.
          GIT_OPTIONAL_LOCKS: '0',
          LC_ALL: 'C',
        },
        maxBuffer: 64 * 1024 * 1024,
        timeout: opts.timeoutMs ?? 120_000,
      },
      (error, stdout, stderr) => {
        if (error)
          reject(
            new GitError(
              args,
              typeof error.code === 'number' ? error.code : null,
              String(stderr),
              String(stdout),
            ),
          );
        else resolve(String(stdout));
      },
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

/** Like `git` but resolves to false instead of throwing when git exits non-zero. */
export async function gitOk(args: readonly string[], opts: RunOptions): Promise<boolean> {
  try {
    await git(args, opts);
    return true;
  } catch (e) {
    if (e instanceof GitError) return false;
    throw e;
  }
}

/**
 * Runs git and keeps at most `maxBytes` of what it prints: once that much has come, git is
 * stopped and `truncated` is true. For output that can be huge (a PR's whole diff), so memory
 * stays bounded and nothing fails on size.
 */
export function gitCapped(
  args: readonly string[],
  opts: RunOptions & { maxBytes: number },
): Promise<{ stdout: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...SAFE_GIT_CONFIG, ...args], {
      cwd: opts.cwd,
      env: {
        ...(opts.replaceEnv ? {} : cleanGitEnv()),
        ...opts.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
        LC_ALL: 'C',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs ?? 120_000);
    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated) return;
      const room = opts.maxBytes - size;
      if (chunk.length >= room) {
        chunks.push(chunk.subarray(0, Math.max(0, room)));
        size = opts.maxBytes;
        truncated = true;
        child.kill('SIGTERM');
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += chunk.toString();
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      // Cut on a character boundary: drop a partial UTF-8 sequence at the end.
      let out = Buffer.concat(chunks).toString('utf8');
      if (truncated) out = out.replace(/�$/, '');
      if (truncated || code === 0) resolve({ stdout: out, truncated });
      else reject(new GitError(args, code, stderr, out));
    });
  });
}
