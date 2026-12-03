import type { BridgeQuery, BridgeWrite } from '@strukt/shared/browser';
import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import type { CheckRun, PrHistoryItem, PrView, Review, VerificationView, WorkflowState } from './types';

/** While a check, review or preview check runs: its progress has no event of its own. */
export const REVIEW_POLL_MS = 3000;
/** Otherwise the engine's events say when to read again; this catches anything no event names. */
export const REVIEW_IDLE_MS = 30_000;
/** Engine events about a space's workflow, PR, checks and reviews. */
const SPACE_REVIEW_EVENTS = /^(pr|ci|review|checks|workflow)\.|^space\.iteration_started$/;

/** Calls `fn` on each engine event about this space's workflow, PR, checks or reviews. */
function onSpaceReviewEvent(spaceId: string, fn: () => void): () => void {
  return (
    bridge()?.onEngineEvent?.((e) => {
      if (e.subjectId === spaceId && SPACE_REVIEW_EVENTS.test(e.type)) fn();
    }) ?? (() => {})
  );
}

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

export const errorText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

/** One read from the engine, or null without one (the plain-browser preview). */
async function read<T>(path: BridgeQuery, input: unknown): Promise<T | null> {
  const b = bridge();
  return b ? b.query<T>(path, input) : null;
}

export async function write<T = unknown>(path: BridgeWrite, input: unknown): Promise<T> {
  const b = bridge();
  if (!b) throw new Error('Open this space in the Strukt app to do that.');
  return b.write<T>(path, input);
}

export interface SpaceReview {
  workflow: WorkflowState | null;
  pr: PrView | null;
  reviews: Review[];
  checks: CheckRun[];
  verify: VerificationView | null;
  error: string | null;
  refresh: () => void;
}

/** Bumped after a write so every panel reading the same space reads again. */
const useBump = create<{ n: number; bump: () => void }>((set) => ({
  n: 0,
  bump: () => set((s) => ({ n: s.n + 1 })),
}));
export const bumpReview = () => useBump.getState().bump();

/** A space's workflow state alone (the phase stepper). */
export function useWorkflow(spaceId: string, watch = true): WorkflowState | null {
  const [state, setState] = useState<WorkflowState | null>(null);
  const n = useBump((s) => s.n);
  useEffect(() => {
    if (!watch) return;
    let live = true;
    const load = () =>
      read<WorkflowState>('workflows.state', { spaceId })
        .then((s) => live && setState(s))
        .catch(() => {});
    void load();
    const off = onSpaceReviewEvent(spaceId, () => void load());
    const timer = setInterval(load, REVIEW_IDLE_MS);
    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, [spaceId, watch, n]);
  return state;
}

/** Every PR the space opened, newest first; empty until the engine answers. */
export function usePrHistory(spaceId: string): PrHistoryItem[] {
  const [items, setItems] = useState<PrHistoryItem[]>([]);
  const n = useBump((s) => s.n);
  useEffect(() => {
    let live = true;
    const load = () =>
      read<PrHistoryItem[]>('prs.history', { spaceId })
        .then((v) => live && v && setItems(v))
        .catch(() => {});
    void load();
    const off = onSpaceReviewEvent(spaceId, () => void load());
    const timer = setInterval(load, REVIEW_IDLE_MS);
    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, [spaceId, n]);
  return items;
}

/** Everything the Review and PR panel shows for a space. */
export function useSpaceReview(spaceId: string): SpaceReview {
  const [data, setData] = useState<Omit<SpaceReview, 'refresh' | 'error'>>({
    workflow: null,
    pr: null,
    reviews: [],
    checks: [],
    verify: null,
  });
  const [error, setError] = useState<string | null>(null);
  const n = useBump((s) => s.n);
  const [tick, setTick] = useState(0);
  // Something running shows progress no event reports: read it every 3 s until it's done.
  const running =
    data.checks.some((c) => c.status === 'running' || c.status === 'queued') ||
    data.reviews.some((r) => r.status === 'running') ||
    Boolean(data.verify?.running);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const [workflow, pr, reviews, checks, verify] = await Promise.all([
          read<WorkflowState>('workflows.state', { spaceId }),
          read<PrView>('prs.view', { spaceId }),
          read<Review[]>('reviews.list', { spaceId }),
          read<CheckRun[]>('checks.list', { spaceId, limit: 5 }),
          read<VerificationView>('verify.state', { spaceId }),
        ]);
        if (!live) return;
        setData({ workflow, pr, reviews: reviews ?? [], checks: checks ?? [], verify });
        setError(null);
      } catch (e) {
        if (live) setError(errorText(e));
      }
    };
    void load();
    const off = onSpaceReviewEvent(spaceId, () => void load());
    const timer = setInterval(() => void load(), running ? REVIEW_POLL_MS : REVIEW_IDLE_MS);
    return () => {
      live = false;
      off();
      clearInterval(timer);
    };
  }, [spaceId, n, tick, running]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { ...data, error, refresh };
}

/** Screenshots already read, by run and index: they never change once taken. */
const shotCache = new Map<string, string>();

/** Screenshots of checks as data URLs, by `runId:index`, each read once. */
export function useShots(wanted: readonly { runId: string; shot: number | 'gif' }[]): Record<string, string> {
  const keys = wanted.map((w) => `${w.runId}:${w.shot}`);
  const sig = keys.join('|');
  const [, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    for (const w of wanted) {
      const key = `${w.runId}:${w.shot}`;
      if (shotCache.has(key)) continue;
      void read<{ dataUrl: string }>('verify.image', { runId: w.runId, shot: w.shot })
        .then((r) => {
          if (!r) return;
          shotCache.set(key, r.dataUrl);
          if (live) setTick((t) => t + 1);
        })
        .catch(() => {});
    }
    return () => {
      live = false;
    };
    // `sig` names exactly the shots wanted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  return Object.fromEntries(keys.flatMap((k) => (shotCache.has(k) ? [[k, shotCache.get(k)!]] : [])));
}

/** A reference as the space panel lists it. */
export interface SpaceReference {
  id: string;
  name: string;
  kind: string;
  role: string;
}

/** The references a space uses (its project's, as its environment has them). */
export function useReferences(spaceId: string, watch = true): SpaceReference[] {
  const [refs, setRefs] = useState<SpaceReference[]>([]);
  useEffect(() => {
    if (!watch) return;
    let live = true;
    void read<{ references: SpaceReference[] }>('verify.state', { spaceId })
      .then((v) => live && v && setRefs(v.references))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [spaceId, watch]);
  return refs;
}
