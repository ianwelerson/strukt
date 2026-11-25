/**
 * Why Claude Code didn't start, in plain words.
 *
 * Until the first SDK message a session keeps the end of Claude Code's stderr. When the process
 * fails before then, the SDK's error ("process exited with code 1", "native binary not found")
 * says little, so the tail and the error are matched against failures that mean one thing each.
 * Anything else shows the last line Claude Code printed, with secrets taken out.
 */
import type { AgentErrorCode } from '@strukt/providers';
import { redactText } from '@strukt/shared';

/** Lines of stderr kept before the first message. */
export const STDERR_TAIL_LINES = 40;

/** The end of a stream of lines, up to `max` of them. */
export class LineTail {
  readonly #lines: string[] = [];
  constructor(readonly max = STDERR_TAIL_LINES) {}
  push(line: string) {
    this.#lines.push(line);
    if (this.#lines.length > this.max) this.#lines.shift();
  }
  get lines(): readonly string[] {
    return this.#lines;
  }
}

export interface StartupFailure {
  message: string;
  code?: AgentErrorCode;
}

interface Known {
  test: RegExp;
  failure: (executable: string | undefined) => StartupFailure;
}

const KNOWN: readonly Known[] = [
  {
    test: /no conversation found with session id/i,
    failure: () => ({
      message:
        'This conversation is gone from Claude. It may have been deleted, or made with another account.',
    }),
  },
  {
    test: /cannot be used with root|as the root user|with root privileges|running as root/i,
    failure: () => ({
      message:
        'Claude Code won’t run as the root user. Start Strukt as your own user, then send your message again.',
    }),
  },
  {
    test: /not logged in|please run \/login|invalid api key|invalid x-api-key|oauth token (has expired|is invalid|was revoked)|authentication_error|authentication failed/i,
    failure: () => ({
      message:
        'Claude didn’t accept the sign-in. Connect Claude again or check your API key in Settings, under Connections, then send your message again.',
      code: 'auth',
    }),
  },
  {
    test: /unknown option|unrecognized option|unknown argument/i,
    failure: () => ({
      message:
        'Your Claude CLI doesn’t take an option Strukt sends. Run claude update in Terminal, then send your message again.',
      code: 'cli_version',
    }),
  },
  {
    test: /sandbox-exec:|sandbox_apply|sandbox initialization failed/i,
    failure: () => ({
      message:
        'The space’s sandbox didn’t load, so Claude didn’t start. Send your message again. If it keeps failing, restart Strukt.',
    }),
  },
  {
    test: /eacces|permission denied/i,
    failure: (exe) => ({
      message: `Strukt isn’t allowed to run Claude Code${exe ? ` at ${exe}` : ''}. Check that the file can be run, then send your message again.`,
    }),
  },
  {
    test: /native binary not found|enoent|no such file or directory|: not found|command not found|exited with code 127/i,
    failure: (exe) => ({
      message: `Strukt couldn’t find Claude Code${exe ? ` at ${exe}` : ''}. Reinstall Strukt, or install Claude Code and run claude update, then send your message again.`,
    }),
  },
];

/** The plain failure for an error before the first SDK message, from it and the stderr tail. */
export function startupFailure(error: unknown, tail: readonly string[], executable?: string): StartupFailure {
  const said = error instanceof Error ? error.message : String(error);
  const text = [...tail, said].join('\n');
  for (const k of KNOWN) if (k.test.test(text)) return k.failure(executable);
  const last = [...tail]
    .reverse()
    .find((l) => l.trim())
    ?.trim();
  if (!last) return { message: redactText(said) };
  return { message: `Claude Code stopped before it started. It said: ${redactText(last).slice(0, 300)}` };
}
