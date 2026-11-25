/**
 * The Claude CLI check: Claude through the `claude` command you are signed in to, with no API key
 * (ADR 0020). It finds the CLI and its version, reads whether it is signed in (`claude auth status`,
 * never the login itself), looks for the Connect Claude token spaces use, makes a space and reads a
 * file in it with a read-only session on the small model. With a token the session runs Strukt's
 * own Claude Code, as spaces do. Without one it runs your `claude`, after the same version check.
 */
import { readClaudeCli, type Exec } from '@strukt/core';
import {
  bundledClaude,
  bundledClaudeCodeVersion,
  cliEnv,
  cliVersionProblem,
  createClaudeProvider,
  findClaude,
  parseCliVersion,
  planName,
  SMALL_MODEL,
  type QueryFn,
} from '@strukt/provider-claude';
import { SECRET_NAMES, type AgentProvider, type SecretSource } from '@strukt/providers';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { checkRecorder, untilResult } from './claude';
import { makeSpace, scratchRepo, workFolder, type Space } from './space';
import type { ServiceCheck } from './run';

export interface ClaudeCliCheckOptions {
  secrets: SecretSource;
  /** The PATH `claude` is looked for on. Default: the process's. */
  path?: string;
  /** Runs the CLI (no shell). Default: execFile without an API key in its environment. */
  run?: Exec;
  /** The Claude Code version the Agent SDK speaks. Default: the installed SDK's. */
  needed?: string | null;
  /** Strukt's own copy of Claude Code. Default: the SDK's bundled binary. */
  bundled?: () => string | null;
  /** The agent provider to check. Default: the real one, reaching Claude through the CLI. */
  agent?: (executable: string) => AgentProvider;
  /** Saves the session's stream as a replay fixture (D22.2), redacted, when the step passes. */
  onReplay?: (ndjson: string) => void;
  /** The Agent SDK's `query` for the real provider (tests). */
  query?: QueryFn;
  /** The word README.md names (tests). Default: a new one each run. */
  word?: string;
}

/** execFile with the CLI's environment (no API key), keeping stdout on failure for the reader. */
const exec: Exec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15_000, env: cliEnv() }, (err, stdout) =>
      err ? reject(Object.assign(err, { stdout: String(stdout) })) : resolve(String(stdout)),
    );
  });

const NO_TOKEN =
  'No Connect Claude token in CLAUDE_CODE_OAUTH_TOKEN or the Keychain, so spaces aren’t checked. The session runs your claude.';

export function claudeCliCheck(options: ClaudeCliCheckOptions): ServiceCheck {
  const run = options.run ?? exec;
  const needed = options.needed === undefined ? bundledClaudeCodeVersion() : options.needed;
  const bundled = options.bundled ?? (() => bundledClaude());
  const word = options.word ?? `harbor-${randomBytes(3).toString('hex')}`;
  let executable: string | null = null;
  let token = false;
  let folder: Awaited<ReturnType<typeof workFolder>> | undefined;
  let space: Space | undefined;

  return {
    id: 'claude-cli',
    name: 'Claude CLI',
    async ready() {
      executable = findClaude(options.path ?? process.env.PATH ?? '');
      return executable
        ? null
        : 'no claude command on the PATH. Install Claude Code and sign in with claude auth login.';
    },
    steps: [
      {
        name: 'Find the CLI',
        async run() {
          let printed: string;
          try {
            printed = await run(executable!, ['--version']);
          } catch {
            throw new Error('claude --version didn’t answer. Reinstall Claude Code or run claude update.');
          }
          const version = parseCliVersion(printed);
          if (!version) throw new Error('claude --version printed no version Strukt can read.');
          token = Boolean(await options.secrets.get(SECRET_NAMES.claudeOauthToken));
          const own = token ? bundled() : null;
          if (own) return `claude ${version}. Sessions run Strukt’s own Claude Code with Connect Claude.`;
          const problem = needed ? cliVersionProblem(version, needed) : null;
          if (problem) throw new Error(problem);
          return `claude ${version}. Sessions run it${needed ? ` (Strukt needs ${needed} or later)` : ''}.`;
        },
      },
      {
        name: 'Signed in',
        async run() {
          const state = await readClaudeCli(run, executable!);
          if (!state.installed) throw new Error('claude didn’t run.');
          if (state.unknown) return 'claude runs. Its sign-in couldn’t be read, so the session will tell.';
          if (!state.loggedIn)
            throw new Error('The Claude CLI isn’t signed in. Run claude auth login in Terminal.');
          return state.method === 'claude.ai'
            ? `Signed in with ${planName(state.plan)}.`
            : `Signed in${state.method ? ` (${state.method})` : ''}.`;
        },
      },
      {
        name: 'Connect Claude',
        skip: () => (token ? null : NO_TOKEN),
        async run() {
          return 'Spaces have a Connect Claude token.';
        },
      },
      {
        name: 'Make a space',
        async run() {
          folder = await workFolder();
          const repo = await scratchRepo(
            folder.dir,
            `# Release check\n\nThe release check word is ${word}.\n`,
          );
          space = await makeSpace(repo, folder.dir, 'strukt-check-claude-cli');
          return `Branch ${space.branch}.`;
        },
      },
      {
        name: 'Read data',
        spends: true,
        timeoutMs: 180_000,
        async run() {
          const recorder =
            options.onReplay && !options.agent
              ? checkRecorder([await options.secrets.get(SECRET_NAMES.claudeOauthToken)], space!, folder!.dir)
              : null;
          const agent =
            options.agent?.(executable!) ??
            createClaudeProvider({
              secrets: options.secrets,
              auth: { kind: 'claude_cli', executable: executable! },
              ...(options.query ? { query: options.query } : {}),
              ...(recorder ? { onSdkMessage: recorder.tap } : {}),
            });
          const session = agent.startSession({ cwd: space!.path, model: SMALL_MODEL, readOnly: true });
          try {
            session.send({ text: 'Read README.md and reply with only the release check word it names.' });
            const events = await untilResult(session.events[Symbol.asyncIterator]());
            const result = events.at(-1);
            if (result?.type !== 'result') throw new Error('The session ended without an answer.');
            if (!result.ok)
              throw new Error(
                `The turn ended: ${result.errors?.length ? result.errors.join(' ') : result.reason}.`,
              );
            const text = events.map((e) => (e.type === 'text' ? e.text : '')).join(' ');
            if (!text.includes(word)) throw new Error('The answer didn’t name the word in README.md.');
            if (recorder?.size) options.onReplay?.(recorder.ndjson());
            return `Read README.md with ${SMALL_MODEL}${token ? ', with Connect Claude' : ', through your claude'}${recorder?.size ? '. Saved its replay' : ''}.`;
          } finally {
            await session.close();
          }
        },
      },
    ],
    async dispose() {
      await folder?.remove();
    },
  };
}
