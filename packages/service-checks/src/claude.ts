/**
 * The Claude check, with an Anthropic API key: the key is accepted and can use Strukt's models,
 * a space is made, and an agent session in it reads a file and answers. The session is read-only
 * and runs on the small model, so it changes nothing and costs a fraction of a cent.
 */
import {
  CLAUDE_MODELS,
  createClaudeProvider,
  createReplayRecorder,
  SMALL_MODEL,
  type QueryFn,
  type ReplayRecorder,
} from '@strukt/provider-claude';
import { SECRET_NAMES, type AgentEvent, type AgentProvider, type SecretSource } from '@strukt/providers';
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { makeSpace, scratchRepo, workFolder, type Space } from './space';
import type { ServiceCheck } from './run';

export interface ClaudeCheckOptions {
  secrets: SecretSource;
  /** The Messages API's base URL. */
  apiUrl?: string;
  fetch?: typeof fetch;
  /** The agent provider to check. Default: the real one, reading the key from `secrets`. */
  agent?: AgentProvider;
  /**
   * Saves the session's message stream as a replay fixture (D22.2), redacted, when the step
   * passes. Only with the real provider (not `agent`).
   */
  onReplay?: (ndjson: string) => void;
  /** The Agent SDK's `query` for the real provider (tests). */
  query?: QueryFn;
  /** The word README.md names (tests). Default: a new one each run. */
  word?: string;
}

/**
 * A recorder for a release check's session: the secrets it read, and the space, its work folder
 * and your home folder as placeholders.
 */
export function checkRecorder(secrets: (string | undefined)[], space: Space, work: string): ReplayRecorder {
  const both = (p: string) => {
    try {
      return [p, realpathSync(p)];
    } catch {
      return [p];
    }
  };
  return createReplayRecorder({
    secrets: secrets.filter((s): s is string => Boolean(s)),
    paths: [
      ...both(space.path).map((p) => ({ path: p, as: '/replay/space' })),
      ...both(work).map((p) => ({ path: p, as: '/replay/work' })),
      ...both(homedir()).map((p) => ({ path: p, as: '/replay/home' })),
    ],
  });
}

/** Reads events until a turn's result, or the stream ends. */
export async function untilResult(events: AsyncIterator<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = [];
  for (;;) {
    const next = await events.next();
    if (next.done) return seen;
    seen.push(next.value);
    if (next.value.type === 'result') return seen;
  }
}

export function claudeCheck(options: ClaudeCheckOptions): ServiceCheck {
  const api = (options.apiUrl ?? 'https://api.anthropic.com').replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;
  const word = options.word ?? `harbor-${randomBytes(3).toString('hex')}`;
  let folder: Awaited<ReturnType<typeof workFolder>> | undefined;
  let space: Space | undefined;

  return {
    id: 'claude',
    name: 'Claude',
    async ready() {
      return (await options.secrets.get(SECRET_NAMES.anthropicApiKey))
        ? null
        : 'no Anthropic API key in ANTHROPIC_API_KEY or the Keychain.';
    },
    steps: [
      {
        name: 'Connect',
        async run() {
          const key = await options.secrets.get(SECRET_NAMES.anthropicApiKey);
          const res = await doFetch(`${api}/v1/models?limit=100`, {
            headers: { 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' },
          });
          if (res.status === 401 || res.status === 403)
            throw new Error('Anthropic didn’t accept the API key.');
          if (!res.ok) throw new Error(`Anthropic answered ${res.status}.`);
          const body = (await res.json()) as { data?: { id: string }[] };
          const ids = new Set((body.data ?? []).map((m) => m.id));
          const missing = CLAUDE_MODELS.filter((m) => !ids.has(m.id)).map((m) => m.id);
          const preferred = CLAUDE_MODELS.find((m) => m.default)!.id;
          if (missing.includes(preferred)) throw new Error(`The key can’t use ${preferred}.`);
          return missing.length
            ? `Not offered to this key: ${missing.join(', ')}.`
            : 'Every Strukt model is offered.';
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
          space = await makeSpace(repo, folder.dir, 'strukt-check-claude');
          return `Branch ${space.branch}.`;
        },
      },
      {
        name: 'Read data',
        spends: true,
        timeoutMs: 180_000,
        async run() {
          const key = await options.secrets.get(SECRET_NAMES.anthropicApiKey);
          const recorder =
            options.onReplay && !options.agent ? checkRecorder([key], space!, folder!.dir) : null;
          const agent =
            options.agent ??
            createClaudeProvider({
              secrets: options.secrets,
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
            return `Read README.md with ${SMALL_MODEL}${recorder?.size ? '. Saved its replay' : ''}.`;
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
