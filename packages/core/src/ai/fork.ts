import {
  addUsage,
  costOf,
  type AgentProvider,
  type CallRecorder,
  type ModelInfo,
  type TokenUsage,
  type UsageTotals,
} from '@strukt/providers';
import type { AgentRuntime, SessionTarget } from './runtime';
import type { AiStore } from './store';

export interface ForkedQuestion {
  /** The `chapter_asks` row the answer goes into. */
  askId: string;
  space: SessionTarget & { worktreePath: string };
  provider: AgentProvider;
  model: string;
  /** The session to branch from; it is never sent anything. */
  resume: string;
  usageBaseline?: UsageTotals | null;
  question: string;
  instructions: string;
  /** How Activity names the call. */
  callName: string;
  /** The fork's own session id, once known. */
  onSession?: (sessionId: string) => void;
  /** The fork's running totals after the answer, to charge its own next fork by increase. */
  onTotals?: (totals: UsageTotals) => void;
}

const pricesOf = (models: ModelInfo[]) => Object.fromEntries(models.map((m) => [m.id, m.price]));

/**
 * Answers one question in a read-only fork of a session, in the background: the answer, its
 * usage and any error go into the ask's row. Old chapters' questions and Ask tabs use it.
 */
export function answerInFork(
  deps: {
    store: AiStore;
    runtime: AgentRuntime;
    calls?: CallRecorder | undefined;
    onError: (error: unknown, context: string) => void;
  },
  q: ForkedQuestion,
): Promise<void> {
  const { store, runtime, onError } = deps;
  const session = q.provider.startSession({
    cwd: q.space.worktreePath,
    model: q.model,
    resume: q.resume,
    ...(q.usageBaseline ? { usageBaseline: q.usageBaseline } : {}),
    fork: true,
    readOnly: true,
    instructions: q.instructions,
    env: { STRUKT_SPACE_ID: q.space.id },
    ...runtime.sessionExtras(q.space, q.provider, 'ask'),
  });
  const call = deps.calls?.start({
    kind: 'turn',
    service: q.provider.id,
    name: q.callName,
    spaceId: q.space.id,
    model: q.model || null,
  });
  return (async () => {
    let answer = '';
    let failure: string | null = null;
    let usage: Record<string, TokenUsage> = {};
    try {
      session.send({ text: q.question });
      for await (const event of session.events) {
        if (event.type === 'session') {
          store.updateAsk(q.askId, { sessionId: event.sessionId });
          q.onSession?.(event.sessionId);
        } else if (event.type === 'text') {
          call?.firstByte();
          answer += (answer ? '\n\n' : '') + event.text;
        } else if (event.type === 'error') failure = event.message;
        else if (event.type === 'result') {
          usage = addUsage(usage, event.usage);
          if (event.totals) q.onTotals?.(event.totals);
          if (!event.ok) failure ??= event.errors?.join(' ') ?? `The answer ended early (${event.reason}).`;
          break;
        }
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      await session.close().catch((e) => onError(e, 'closing an ask session'));
    }
    call?.end({
      outcome: failure && !answer ? 'error' : 'ok',
      usage,
      costUsd: costOf(usage, pricesOf(await runtime.modelsOf(q.provider).catch(() => []))),
      ...(failure ? { error: failure } : {}),
    });
    store.updateAsk(q.askId, {
      answer,
      status: failure && !answer ? 'error' : 'done',
      error: failure,
      answeredAt: Date.now(),
    });
  })();
}
