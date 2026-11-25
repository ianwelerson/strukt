import type { BridgeQuery, BridgeWrite } from '@strukt/shared/browser';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { sampleRead } from './sample';
import type { ChatMessage, Quote, ReviewDetail, ReviewList } from './types';

/** While Code Review is open: the list and the selected PR are read again this often. */
export const CR_POLL_MS = 3000;
/** The sidebar's count is read this often while Code Review is on. */
export const CR_COUNT_MS = 60_000;

export const errorText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** Reads from the engine; the plain-browser preview reads the mock's sample instead. */
export async function read<T>(path: BridgeQuery, input: unknown): Promise<T | null> {
  const b = bridge();
  return b ? b.query<T>(path, input) : (sampleRead(path, input) as T | null);
}

export async function write<T = unknown>(path: BridgeWrite, input: unknown): Promise<T> {
  const b = bridge();
  if (!b) throw new Error('Open Strukt connected to its engine to do that.');
  return b.write<T>(path, input);
}

export type ReviewTab = 'overview' | 'files' | 'chat' | 'draft';

interface CodeReviewState {
  list: ReviewList | null;
  showHidden: boolean;
  selected: string | null;
  tab: ReviewTab;
  detail: ReviewDetail | null;
  /** Lines quoted into the next chat question (Ask about this hunk). */
  quote: Quote | null;
  /** The file the Files tab shows, and the line to scroll to in it. */
  file: string | null;
  fileLine: number | null;
  error: string | null;
  /** Bumped by writes, so the Files and Chat tabs read again. */
  version: number;
  load: () => Promise<void>;
  select: (id: string) => void;
  setTab: (tab: ReviewTab) => void;
  setShowHidden: (on: boolean) => void;
  setQuote: (q: Quote | null) => void;
  setFile: (path: string | null, line?: number | null) => void;
  /** Runs a write, then reads again. Returns its answer; errors show in the view. */
  act: <T = unknown>(path: BridgeWrite, input: unknown) => Promise<T | undefined>;
}

export const useCodeReview = create<CodeReviewState>()((set, get) => ({
  list: null,
  showHidden: false,
  selected: null,
  tab: 'overview',
  detail: null,
  quote: null,
  file: null,
  fileLine: null,
  error: null,
  version: 0,
  async load() {
    try {
      const list = await read<ReviewList>('codeReview.list', { hidden: get().showHidden });
      if (!list) return;
      let selected = get().selected;
      if (!selected || !list.items.some((i) => i.id === selected)) selected = list.items[0]?.id ?? null;
      const detail = selected ? await read<ReviewDetail>('codeReview.get', { codeReviewId: selected }) : null;
      // A PR whose checkout is missing is checked out when you open it.
      if (detail && detail.checkout.state === 'none' && detail.state === 'open')
        void write('codeReview.checkout', { codeReviewId: detail.id }).catch(() => {});
      set({ list, selected, detail, error: null });
    } catch (e) {
      set({ error: errorText(e) });
    }
  },
  select(id) {
    if (id === get().selected) return;
    set({ selected: id, tab: 'overview', detail: null, quote: null, file: null, fileLine: null });
    void get().load();
  },
  setTab: (tab) => set({ tab }),
  setShowHidden(on) {
    set({ showHidden: on, selected: null, detail: null });
    void get().load();
  },
  setQuote: (quote) => set({ quote }),
  setFile: (file, line = null) => set({ file, fileLine: line }),
  async act(path, input) {
    try {
      const out = await write<never>(path, input);
      set((s) => ({ version: s.version + 1, error: null }));
      await get().load();
      return out;
    } catch (e) {
      set({ error: errorText(e) });
      return undefined;
    }
  },
}));

/** Reads the list now and every few seconds while Code Review is on screen. */
export function useCodeReviewPolling(): void {
  const load = useCodeReview((s) => s.load);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), CR_POLL_MS);
    return () => clearInterval(t);
  }, [load]);
}

/** PRs waiting for you that you haven't posted a review on: the sidebar's count. */
export const useReviewCount = create<{ count: number; refresh: () => Promise<void> }>()((set) => ({
  count: 0,
  async refresh() {
    const list = await read<ReviewList>('codeReview.list', {}).catch(() => null);
    if (list) set({ count: list.items.filter((i) => i.verdict.from !== 'posted').length });
  },
}));

/** Keeps the sidebar count fresh while the feature is on. */
export function useReviewCountPolling(on: boolean): number {
  const count = useReviewCount((s) => s.count);
  const refresh = useReviewCount((s) => s.refresh);
  useEffect(() => {
    if (!on) return;
    void refresh();
    const t = setInterval(() => void refresh(), CR_COUNT_MS);
    return () => clearInterval(t);
  }, [on, refresh]);
  return on ? count : 0;
}

/** The chat of the selected PR, read again while it answers. */
export function useChat(id: string | null): { messages: ChatMessage[]; answering: boolean } | null {
  const version = useCodeReview((s) => s.version);
  const [state, setState] = useState<{ messages: ChatMessage[]; answering: boolean } | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const m = await read<{ messages: ChatMessage[]; answering: boolean }>('codeReview.messages', {
        codeReviewId: id,
      }).catch(() => null);
      if (!live) return;
      if (m) setState(m);
      timer = setTimeout(() => void tick(), m?.answering ? 700 : CR_POLL_MS);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, version, setState]);
  return state;
}
