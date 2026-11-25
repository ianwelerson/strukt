import { useEffect } from 'react';
import { create } from 'zustand';
import { useWorkspace } from './workspace';

/** A local URL a space's dev server printed (spaces.listening, D34.1). */
export interface PrintedUrl {
  url: string;
  port: number | null;
  source: 'run' | 'terminal';
  /** Something in the space listens on its port right now. */
  live: boolean;
}

/** A TCP port one of the space's processes listens on. */
export interface ListeningPort {
  port: number;
  address: string;
  pid: number;
  command: string;
  url: string;
  inBlock: boolean;
}

export interface SpaceListening {
  spaceId: string;
  portStart: number | null;
  urls: PrintedUrl[];
  ports: ListeningPort[];
  checkedAt: number;
}

/** A URL to open, and what serves it. */
export interface LiveUrl {
  url: string;
  /** The program listening, when known (`node`). */
  by: string | null;
}

/** No signal for this: read it again this often while the space is open. */
const POLL_MS = 5000;

/** Sample data: the working space runs a dev server. */
const SAMPLE: Record<string, LiveUrl[]> = {
  yearly: [
    { url: 'http://localhost:4310/', by: 'node' },
    { url: 'http://localhost:4316/', by: 'node' },
  ],
};

/** "http://localhost:4310/" as "localhost:4310". */
export const shortUrl = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/**
 * The URLs to offer, newest printed first: printed URLs whose port listens, then ports of the
 * space's own block that printed nothing. Each port once.
 */
export function liveUrls(l: SpaceListening | null): LiveUrl[] {
  if (!l) return [];
  const out: LiveUrl[] = [];
  const seen = new Set<number | string>();
  const byPort = new Map(l.ports.map((p) => [p.port, p.command]));
  for (const u of l.urls) {
    const key = u.port ?? u.url;
    if (!u.live || seen.has(key)) continue;
    seen.add(key);
    out.push({ url: u.url, by: (u.port !== null ? byPort.get(u.port) : undefined) ?? null });
  }
  for (const p of l.ports) {
    if (!p.inBlock || seen.has(p.port)) continue;
    seen.add(p.port);
    out.push({ url: p.url, by: p.command || null });
  }
  return out;
}

const live = () =>
  typeof window !== 'undefined' && Boolean(window.strukt) && useWorkspace.getState().source === 'engine';

/** Each open space's live URLs, read by one poll however many places show them. */
const useListening = create<{ urls: Record<string, LiveUrl[]> }>(() => ({ urls: {} }));

/** One poll per space, shared: how many places watch it, and its timer. */
const polls = new Map<string, { watchers: number; stop: () => void }>();

/** Starts reading a space's URLs (or joins the poll already running); returns a stop function. */
function watch(spaceId: string): () => void {
  let poll = polls.get(spaceId);
  if (!poll) {
    let current = true;
    const set = (urls: LiveUrl[]) =>
      current && useListening.setState((s) => ({ urls: { ...s.urls, [spaceId]: urls } }));
    const load = () =>
      window.strukt!.query<SpaceListening>('spaces.listening', { spaceId }).then(
        (l) => set(liveUrls(l)),
        () => set([]),
      );
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    poll = {
      watchers: 0,
      stop: () => {
        current = false;
        clearInterval(timer);
        useListening.setState((s) => {
          const { [spaceId]: _gone, ...rest } = s.urls;
          return { urls: rest };
        });
      },
    };
    polls.set(spaceId, poll);
  }
  poll.watchers += 1;
  const mine = poll;
  return () => {
    mine.watchers -= 1;
    if (mine.watchers > 0 || polls.get(spaceId) !== mine) return;
    polls.delete(spaceId);
    mine.stop();
  };
}

/**
 * The live URLs of a space, read while it is open. The Overview and the status bar share one
 * poll of spaces.listening. Sample data shows the working space's.
 */
export function useLiveUrls(spaceId: string | undefined): LiveUrl[] {
  const source = useWorkspace((s) => s.source);
  useEffect(() => {
    if (!spaceId || !live()) return;
    return watch(spaceId);
  }, [spaceId, source]);
  const read = useListening((s) => (spaceId ? s.urls[spaceId] : undefined));
  if (!spaceId) return NONE;
  if (source !== 'engine') return SAMPLE[spaceId] ?? NONE;
  return read ?? NONE;
}

const NONE: LiveUrl[] = [];
