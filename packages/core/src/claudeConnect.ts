/**
 * Connect Claude (ADR 0020): a token for Strukt from your Claude account, made by your own
 * `claude setup-token`. Spaces run `claude` in a sandbox that can't read the login the Claude CLI
 * keeps in your keychain, so they sign in with this token instead.
 *
 * Strukt runs `setup-token` in a terminal of its own (`script` gives it one), the CLI opens your
 * browser, and once you approve there it prints the token. Strukt takes it from that output,
 * saves it in the Keychain and ends the command. It never reads the CLI's own login. When your
 * browser can't hand the sign-in back by itself, the CLI asks for a code: you paste it in Strukt.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { isKeychainError, SECRET_NAMES, type SecretStore } from '@strukt/providers';
import { StruktError, type Logger } from '@strukt/shared';
import { z } from 'zod';

/** Where connecting Claude is. */
export type ClaudeConnectState =
  | { status: 'idle' }
  /** The browser is open (or `url` opens it) for you to approve. */
  | { status: 'waiting'; url: string | null }
  /** The browser gave you a code to paste here. */
  | { status: 'needs_code'; url: string | null }
  | { status: 'done' }
  | { status: 'failed'; error: string };

export const ClaudeCodeInput = z.object({ code: z.string().trim().min(4).max(2000) });

/**
 * A token you made yourself with `claude setup-token` in Terminal: the fallback when Strukt can't
 * read the command's screen. Loose on purpose, so a change to the token's format doesn't block it.
 */
export const ClaudeTokenInput = z.object({ token: z.string().trim().min(20).max(4000) });

/** The token in what you pasted: the CLI's own shape, or else the one word you pasted. */
export function tokenFromPaste(pasted: string): string | null {
  const text = pasted.trim();
  const shaped = TOKEN.exec(text.replace(/\s+/g, ''))?.[0];
  if (shaped) return shaped;
  return /^[\x21-\x7e]{20,4000}$/.test(text) ? text : null;
}

/** Escape sequences a terminal app draws with: colors, cursor moves, titles. */
// eslint-disable-next-line no-control-regex -- terminal escape sequences are control characters
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
/** Moves the cursor to a column or forward: the CLI draws the gaps between words this way. */
// eslint-disable-next-line no-control-regex -- terminal escape sequences are control characters
const CURSOR_GAP = /\x1b\[\d*[CG]/g;
export const plainText = (raw: string): string =>
  raw.replace(CURSOR_GAP, ' ').replace(ANSI, '').replace(/\r/g, '\n');

const TOKEN = /\bsk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}/;
const URL_RE = /https:\/\/[^\s"'<>]+/g;

/** What the command's output says so far: the sign-in page, a code prompt, the token. */
export function readSetupOutput(raw: string): {
  url: string | null;
  needsCode: boolean;
  token: string | null;
} {
  const text = plainText(raw);
  // A long token can wrap: join the lines right after its label that hold only token characters.
  const after = text.split(/Your\s+OAuth\s+token[^\n]*\n/)[1];
  const pieces: string[] = [];
  for (const line of (after ?? '').split('\n').map((l) => l.trim())) {
    if (!line && !pieces.length) continue;
    if (!/^[A-Za-z0-9_-]+$/.test(line)) break;
    pieces.push(line);
  }
  const token = TOKEN.exec(pieces.join(''))?.[0] ?? TOKEN.exec(text)?.[0] ?? null;
  const urls = [...text.matchAll(URL_RE)].map((m) => m[0]).filter((u) => /oauth|authorize|login/i.test(u));
  return {
    url: urls.at(-1) ?? null,
    needsCode: /paste\s+(the\s+)?code/i.test(text),
    token,
  };
}

/**
 * Why `claude setup-token` ended without a token, from the end of its output. Only phrases that
 * mean exactly one thing count; anything else gets the general message, never a guess.
 */
export function setupTokenFailure(text: string, exitCode: number | null = null): string {
  const tail = text.replace(/\s+/g, ' ').slice(-2000);
  // `sh` couldn't find `claude` (exit 127), or said so in its own words.
  if (exitCode === 127 || /\bclaude: (?:command )?not found\b/i.test(tail))
    return 'The Claude CLI isn’t installed. Install Claude Code first.';
  if (
    /\b(?:requires|needs) an? (?:active |paid )?(?:Claude )?(?:\w+ )?subscription\b/i.test(tail) ||
    /\b(?:Claude )?subscription (?:is )?required\b/i.test(tail)
  )
    return 'This needs a Claude subscription. Use an API key instead.';
  return 'The sign-in ended before a token came back. Try again.';
}

/** What the log may say about a failed save: the error's words, never the token. */
const keychainFailure = (error: unknown, token: string) => ({
  name: error instanceof Error ? error.name : typeof error,
  message: (error instanceof Error ? error.message : String(error)).split(token).join('[token]'),
  ...(isKeychainError(error) ? { problem: error.problem } : {}),
});

export interface ClaudeConnectDeps {
  secrets: SecretStore;
  /** Called once the token is saved: use the Claude CLI login from now on. */
  onConnected: () => void;
  log?: Logger;
  /** The environment `claude` runs with (its PATH finds it). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Starts the command; tests pass a fake. */
  start?: (env: Record<string, string | undefined>) => ChildProcess;
  /** Longest the whole sign-in may take. */
  timeoutMs?: number;
  /** Signing in is off (demo mode): starting fails with this, and nothing runs. */
  blocked?: string;
  /**
   * The Keychain entry the token goes to. Default: the main account's (`claude.oauthToken`).
   * Another Claude account (D22.3) has its own.
   */
  secretName?: string;
  /** Set for the command: another account's `CLAUDE_CONFIG_DIR`, so your CLI's own folder is untouched. */
  extraEnv?: Readonly<Record<string, string>>;
}

/** The line the pipeline writes to stderr once `script` ends, with its exit code. */
export const SETUP_EXIT_MARK = 'strukt-setup-exit:';
const EXIT_LINE = new RegExp(`${SETUP_EXIT_MARK}(\\d+)\\s*`);

/**
 * `claude setup-token` in a 1000-column terminal, so the token never wraps mid-line.
 *
 * `script` gives it the terminal, but `script` can't start on a socket, and Node's stdio pipes
 * on macOS are sockets (`tcgetattr/ioctl: Operation not supported on socket`). So `cat` sits on
 * each side and hands `script` real pipes. When `script` ends, the line with SETUP_EXIT_MARK says
 * so with its exit code, and closing stdin then ends the `cat` in front.
 */
export const SETUP_PIPELINE =
  "cat | { /usr/bin/script -q /dev/null /bin/sh -c 'stty cols 1000 rows 60; exec claude setup-token'; " +
  `echo "${SETUP_EXIT_MARK}$?" >&2; } | cat`;

/** Its own process group, so ending it ends `cat`, `script` and `claude` together. */
export const startSetupToken = (env: Record<string, string | undefined>) =>
  spawn('/bin/sh', ['-c', SETUP_PIPELINE], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });

export function createClaudeConnect(deps: ClaudeConnectDeps) {
  const secretName = deps.secretName ?? SECRET_NAMES.claudeOauthToken;
  let state: ClaudeConnectState = { status: 'idle' };
  let child: ChildProcess | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function end(next: ClaudeConnectState) {
    state = next;
    clearTimeout(timer);
    const c = child;
    child = null;
    if (!c || c.exitCode !== null) return;
    c.stdin?.end();
    // The pipeline runs in its own group: end all of it, not only the shell.
    if (!deps.start && c.pid) {
      try {
        process.kill(-c.pid, 'SIGTERM');
        return;
      } catch {
        // The group is gone already: end the shell alone.
      }
    }
    c.kill('SIGTERM');
  }

  return {
    state: (): ClaudeConnectState => state,

    /** Starts signing in (or returns where the one running is). */
    start(): ClaudeConnectState {
      if (deps.blocked) return (state = { status: 'failed', error: deps.blocked });
      if (child) return state;
      let out = '';
      let pressedEnter = false;
      /** The exit code `script` ended with, from the pipeline's last line. */
      let scriptExit: number | null = null;
      const env: Record<string, string | undefined> = {
        ...(deps.env ?? process.env),
        ...deps.extraEnv,
        TERM: 'xterm-256color',
      };
      // An API key in the environment would make the CLI skip the account sign-in.
      delete env.ANTHROPIC_API_KEY;
      delete env.CLAUDE_CODE_OAUTH_TOKEN;
      const c = (deps.start ?? startSetupToken)(env);
      child = c;
      state = { status: 'waiting', url: null };
      timer = setTimeout(
        () => end({ status: 'failed', error: 'The sign-in took too long. Try again.' }),
        deps.timeoutMs ?? 10 * 60_000,
      );
      const read = (chunk: Buffer) => {
        if (child !== c) return;
        let text = chunk.toString('utf8');
        const mark = EXIT_LINE.exec(text);
        if (mark) {
          // `script` ended: close stdin so the `cat` in front ends and the pipeline exits.
          scriptExit = Number(mark[1]);
          text = text.replace(mark[0], '');
          c.stdin?.end();
        }
        out = (out + text).slice(-200_000);
        const seen = readSetupOutput(out);
        if (seen.token) {
          const token = seen.token;
          out = '';
          end({ status: 'waiting', url: null });
          void deps.secrets
            .set(secretName, token)
            .then(() => {
              deps.onConnected();
              state = { status: 'done' };
              deps.log?.info('connected Claude with a token from claude setup-token');
            })
            .catch((error: unknown) => {
              deps.log?.warn({ error: keychainFailure(error, token) }, 'could not save the Claude token');
              state = {
                status: 'failed',
                error: isKeychainError(error)
                  ? error.message.split(token).join('[token]')
                  : "The token couldn't be saved in the Keychain. Try again.",
              };
            });
          return;
        }
        // A screen that waits for Enter before it opens the browser.
        if (!pressedEnter && /press\s+enter/i.test(plainText(out))) {
          pressedEnter = true;
          c.stdin?.write('\r');
        }
        state = seen.needsCode
          ? { status: 'needs_code', url: seen.url }
          : { status: 'waiting', url: seen.url };
      };
      c.stdout?.on('data', read);
      c.stderr?.on('data', read);
      c.once('error', () => {
        if (child === c)
          end({ status: 'failed', error: 'The Claude CLI isn’t installed. Install Claude Code first.' });
      });
      c.once('exit', (exitCode) => {
        if (child !== c) return;
        const code = scriptExit ?? exitCode;
        const text = plainText(out);
        // No token came back, so the output holds nothing secret: its end says what went wrong.
        deps.log?.warn(
          { output: text.replace(/\s+/g, ' ').slice(-600), code },
          'claude setup-token ended without a token',
        );
        end({ status: 'failed', error: setupTokenFailure(text, code) });
      });
      return state;
    },

    /** Sends the code the browser showed you. */
    code(input: z.input<typeof ClaudeCodeInput>): ClaudeConnectState {
      const { code } = ClaudeCodeInput.parse(input);
      // Taken whether or not the prompt was spotted: the CLI's screen may change.
      if (!child || (state.status !== 'needs_code' && state.status !== 'waiting'))
        throw new StruktError('CONFLICT', 'Nothing is waiting for a code. Start again.');
      child.stdin?.write(`${code}\r`);
      state = { status: 'waiting', url: state.url };
      return state;
    },

    /** Saves a token you pasted from Terminal, and stops any sign-in under way. */
    async saveToken(input: z.input<typeof ClaudeTokenInput>): Promise<ClaudeConnectState> {
      if (deps.blocked) throw new StruktError('UNAVAILABLE', deps.blocked);
      const token = tokenFromPaste(ClaudeTokenInput.parse(input).token);
      if (!token)
        throw new StruktError('INVALID_INPUT', 'Paste only the token Terminal printed, with no spaces.');
      end({ status: 'waiting', url: null });
      await deps.secrets.set(secretName, token);
      deps.onConnected();
      state = { status: 'done' };
      deps.log?.info('connected Claude with a token pasted from Terminal');
      return state;
    },

    cancel(): ClaudeConnectState {
      end({ status: 'idle' });
      return state;
    },

    /** Whether a token is saved. Never returns it. */
    async connected(): Promise<boolean> {
      return Boolean(await deps.secrets.get(secretName));
    },

    /** Forgets the token: spaces go back to needing it. */
    async disconnect(): Promise<void> {
      await deps.secrets.delete(secretName);
      end({ status: 'idle' });
    },
  };
}

export type ClaudeConnect = ReturnType<typeof createClaudeConnect>;
