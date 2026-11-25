import type { BridgeQuery, BridgeWrite } from '@strukt/shared/browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createSampleBridge } from './sample';
import type { CardAnswer, Changes, ModelOption, Timeline } from './types';

/** What the AI screens need from the engine: reads and writes. */
export interface AiBridge {
  query<T>(path: BridgeQuery, input?: unknown): Promise<T>;
  write<T>(path: BridgeWrite, input: unknown): Promise<T>;
}

let sample: AiBridge | undefined;

/** The desktop bridge in the app; made-up sample data in a plain browser. */
export function aiBridge(): AiBridge {
  if (typeof window !== 'undefined' && window.strukt) return window.strukt;
  return (sample ??= createSampleBridge());
}

/** Poll faster while a turn runs so text streams in. */
export const POLL_WORKING_MS = 300;
export const POLL_IDLE_MS = 2000;

const message = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

export interface AiSession {
  timeline: Timeline | null;
  error: string | null;
  /** Reads another chapter (null for the open one). */
  viewChapter: (chapterId: string | null) => void;
  viewing: string | null;
  send: (
    text: string,
    now?: boolean,
    extras?: { attachments?: string[]; mentions?: string[] },
  ) => Promise<boolean>;
  /** Edit and send again (D22.1): the AI continues from before that message. */
  editMessage: (seq: number, text: string) => Promise<boolean>;
  /** Reverts the file changes of an earlier attempt, by its rollback mark: until when Undo works. */
  revertAttempt: (markSeq: number) => Promise<number | null>;
  /** Undoes that revert, within 10 s. */
  undoRevert: (markSeq: number) => Promise<void>;
  /** Take over: the command that opens the session in a terminal, or null when it failed. */
  takeOver: () => Promise<{ command: string[]; cwd: string } | null>;
  handBack: () => Promise<void>;
  stop: () => Promise<void>;
  sendNow: (waitingId: string) => Promise<void>;
  cancelWaiting: (waitingId: string) => Promise<string>;
  setModel: (model: string, effort?: string) => Promise<void>;
  /** Switches the provider; a chapter that has talked gives way to a new one. */
  setProvider: (provider: string) => Promise<void>;
  compact: () => Promise<void>;
  /** Answers an Inbox card (a question or an approval). */
  answerCard: (cardId: string, answer: CardAnswer) => Promise<void>;
  refresh: () => void;
}

/**
 * A space's conversation, kept up to date by polling the engine with the last sequence number
 * it has. The engine owns the session, so leaving and coming back catches up.
 */
export function useAiSession(spaceId: string): AiSession {
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const current = useRef<Timeline | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    current.current = null;
    const poll = async () => {
      const have = current.current;
      try {
        const next = await aiBridge().query<Timeline>('ai.timeline', {
          spaceId,
          ...(viewing ? { chapterId: viewing } : {}),
          ...(have ? { afterSeq: have.lastSeq } : {}),
        });
        if (stopped) return;
        const merged =
          have && have.chapter?.id === next.chapter?.id
            ? { ...next, entries: next.entries.length ? [...have.entries, ...next.entries] : have.entries }
            : have
              ? // A new chapter started: read it from the start.
                await aiBridge().query<Timeline>('ai.timeline', {
                  spaceId,
                  ...(viewing ? { chapterId: viewing } : {}),
                })
              : next;
        if (stopped) return;
        current.current = merged;
        setTimeline(merged);
        setError(null);
      } catch (e) {
        if (!stopped) setError(message(e));
      }
      if (stopped) return;
      const working = current.current?.live.status !== 'idle';
      timer = setTimeout(poll, working ? POLL_WORKING_MS : POLL_IDLE_MS);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [spaceId, viewing, tick]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const write = useCallback(
    async <T>(path: BridgeWrite, input: Record<string, unknown>): Promise<T | undefined> => {
      try {
        const result = await aiBridge().write<T>(path, { spaceId, ...input });
        setError(null);
        refresh();
        return result;
      } catch (e) {
        setError(message(e));
        return undefined;
      }
    },
    [spaceId, refresh],
  );

  return {
    timeline,
    error,
    viewing,
    viewChapter: setViewing,
    send: async (text, now, extras) =>
      (await write('ai.send', {
        text,
        ...(now ? { now: true } : {}),
        ...(extras?.attachments?.length ? { attachments: extras.attachments } : {}),
        ...(extras?.mentions?.length ? { mentions: extras.mentions } : {}),
      })) !== undefined,
    editMessage: async (seq, text) => (await write('ai.editMessage', { seq, text })) !== undefined,
    revertAttempt: async (seq) =>
      (await write<{ undoUntil?: number | null }>('ai.revertAttempt', { seq }))?.undoUntil ?? null,
    undoRevert: async (seq) => void (await write('ai.undoRevertAttempt', { seq })),
    takeOver: async () => (await write<{ command: string[]; cwd: string }>('ai.takeOver', {})) ?? null,
    handBack: async () => void (await write('ai.handBack', {})),
    stop: async () => void (await write('ai.stop', {})),
    sendNow: async (waitingId) => void (await write('ai.sendNow', { waitingId })),
    cancelWaiting: async (waitingId) =>
      (await write<{ text: string }>('ai.cancelWaiting', { waitingId }))?.text ?? '',
    setModel: async (model, effort) =>
      void (await write('ai.setModel', { model, ...(effort ? { effort } : {}) })),
    setProvider: async (provider) => {
      await write('ai.setProvider', { provider });
      refresh();
    },
    compact: async () => void (await write('ai.compact', {})),
    answerCard: async (cardId, answer) => {
      try {
        // Cards take no space id: the engine knows whose card it is.
        await aiBridge().write('inbox.answer', { cardId, ...answer });
        setError(null);
        refresh();
      } catch (e) {
        setError(message(e));
      }
    },
    refresh,
  };
}

export interface ModelsState {
  /** The provider the space's chapter runs on. */
  provider: string;
  /** `unavailable` says why one can't run in this space (an experimental one). */
  providers: { id: string; label: string; unavailable?: string | null; gaps?: string[] }[];
  models: ModelOption[];
}

/** The providers, and the space provider's models, for the picker. `key` reloads them. */
export function useModels(spaceId: string, key: unknown = null): ModelsState {
  const [state, setState] = useState<ModelsState>({ provider: '', providers: [], models: [] });
  useEffect(() => {
    let live = true;
    Promise.all([
      aiBridge().query<{ provider: string; models: ModelOption[] }>('ai.models', { spaceId }),
      aiBridge()
        .query<{ id: string; label: string; unavailable?: string | null; gaps?: string[] }[]>('ai.providers')
        .catch(() => []),
    ])
      .then(([r, providers]) => live && setState({ provider: r.provider, models: r.models, providers }))
      .catch(() => live && setState({ provider: '', providers: [], models: [] }));
    return () => {
      live = false;
    };
  }, [spaceId, key]);
  return state;
}

/** The Changes list, refreshed when a turn ends (and every few seconds). */
export function useChanges(
  spaceId: string,
  turnKey: string,
): { changes: Changes | null; error: string | null } {
  const [changes, setChanges] = useState<Changes | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      aiBridge()
        .query<Changes>('ai.changes', { spaceId })
        .then((c) => {
          if (!live) return;
          setChanges(c);
          setError(null);
        })
        .catch((e: unknown) => live && setError(message(e)));
    void load();
    const timer = setInterval(load, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [spaceId, turnKey]);
  return { changes, error };
}
