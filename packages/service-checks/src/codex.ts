/**
 * The Codex check (D25.9): the Codex provider against the real `codex app-server`, for when the
 * owner lends an account. It is what moves Codex from Experimental. It runs only with the CLI
 * installed and an account: an OpenAI key (`OPENAI_API_KEY`, or Codex's key in the Keychain), or
 * `STRUKT_CHECK_CODEX_SIGNED_IN=1` for the sign-in Codex's own CLI keeps. Starting it, reading the
 * account and the models spend no tokens. The turns spend tokens on that account, so they run only
 * when the run isn't read-only (the owner's go).
 */
import {
  CODEX_COMMAND,
  CODEX_KEY_SECRET,
  CODEX_PROTOCOL,
  createCodexProvider,
  findExecutable,
  MIN_CODEX_VERSION,
  type CodexProvider,
  type CodexProviderOptions,
} from '@strukt/provider-codex';
import type { SecretSource, ToolCall } from '@strukt/providers';
import { randomBytes } from 'node:crypto';
import { untilResult } from './claude';
import type { ServiceCheck } from './run';
import { makeSpace, scratchRepo, workFolder, type Space } from './space';

export interface CodexCheckOptions {
  secrets: SecretSource;
  /** The PATH the CLI is looked for on. */
  path?: string;
  /** `STRUKT_CHECK_CODEX`: the CLI's full path, when it isn't on the PATH. */
  command?: string;
  /** `STRUKT_CHECK_CODEX_SIGNED_IN=1`: check with Codex's own sign-in instead of a key. */
  ownSignIn?: boolean;
  /** `STRUKT_CHECK_CODEX_MODEL`: the model the turns use. Default: Codex's own. */
  model?: string;
  /** Tests: the provider's options (the fake app-server). Default: the real CLI. */
  provider?: Partial<CodexProviderOptions>;
}

export function codexCheck(options: CodexCheckOptions): ServiceCheck {
  const word = `harbor-${randomBytes(3).toString('hex')}`;
  let codex: CodexProvider | null = null;
  let folder: Awaited<ReturnType<typeof workFolder>> | undefined;
  let space: Space | undefined;
  const model = () => options.model ?? 'default';

  return {
    id: 'codex',
    name: 'Codex',
    async ready() {
      const command =
        options.provider?.command ??
        findExecutable(options.command?.trim() || CODEX_COMMAND, options.path ?? process.env.PATH ?? '');
      if (!command)
        return `no ${CODEX_COMMAND} on the PATH. Install the Codex CLI ${MIN_CODEX_VERSION} or later, or set STRUKT_CHECK_CODEX.`;
      const key = await options.secrets.get(CODEX_KEY_SECRET).catch(() => undefined);
      if (!key && !options.ownSignIn)
        return 'no account was lent. Set OPENAI_API_KEY, or STRUKT_CHECK_CODEX_SIGNED_IN=1 to use Codex’s own sign-in.';
      codex = createCodexProvider({ secrets: options.secrets, command, ...options.provider });
      return null;
    },
    steps: [
      {
        name: 'Start, sign in and list models',
        async run() {
          const account = await codex!.account!();
          if (!account)
            throw new Error('The app-server didn’t answer. Run codex app-server by hand to see why.');
          if (!account.signedIn) throw new Error('Codex isn’t signed in with the account that was lent.');
          const models = await codex!.models();
          const windows = account.windows.map((w) => `${w.limit} ${Math.round(w.used * 100)}%`).join(', ');
          return `Codex ${codex!.lastVersion() ?? 'version unknown'} (${CODEX_PROTOCOL}), ${account.source}. Models ${models.map((m) => m.id).join(', ')}.${windows ? ` Limits ${windows}.` : ''}`;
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
          space = await makeSpace(repo, folder.dir, 'strukt-check-codex');
          return `Branch ${space.branch}.`;
        },
      },
      {
        name: 'One read-only turn',
        spends: true,
        timeoutMs: 180_000,
        async run() {
          const session = codex!.startSession({ cwd: space!.path, model: model(), readOnly: true });
          try {
            session.send({ text: 'Read README.md and reply with only the release check word it names.' });
            const events = await untilResult(session.events[Symbol.asyncIterator]());
            const result = events.at(-1);
            if (result?.type !== 'result') throw new Error('The session ended without an answer.');
            if (!result.ok) throw new Error(`The turn ended: ${result.reason}.`);
            const text = events.map((e) => (e.type === 'text' ? e.text : '')).join(' ');
            if (!text.includes(word)) throw new Error('The answer didn’t name the word in README.md.');
            const tokens = Object.values(result.usage).reduce((n, u) => n + u.input + u.output, 0);
            if (!tokens) throw new Error('Codex reported no token usage.');
            return `Read README.md, ${tokens} tokens.`;
          } finally {
            await session.close();
          }
        },
      },
      {
        name: 'Asks before a command',
        spends: true,
        timeoutMs: 180_000,
        async run() {
          const asked: ToolCall[] = [];
          const session = codex!.startSession({
            cwd: space!.path,
            model: model(),
            toolPermit: {
              check: () => ({ decision: 'ask', reason: 'The release check asks before every command.' }),
              approve: async (call) => {
                asked.push(call);
                return { allow: true };
              },
              ask: async () => null,
            },
          });
          try {
            session.send({
              text: `Run this exact shell command and reply with what it printed: echo ${word} > check.txt && cat check.txt`,
            });
            const events = await untilResult(session.events[Symbol.asyncIterator]());
            const result = events.at(-1);
            if (result?.type !== 'result' || !result.ok) throw new Error('The turn didn’t finish.');
            if (!asked.some((c) => c.tool === 'Bash' && String(c.input.command).includes(word)))
              throw new Error('Codex ran the command without asking.');
            return `Asked before ${asked.length} command${asked.length === 1 ? '' : 's'}, and the answer reached Codex.`;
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
