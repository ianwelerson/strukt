/**
 * The items that need you today: one per ticket, pull request or space, whatever the source.
 * Computed on read from what Strukt already holds; only snooze and dismiss are stored.
 *
 * Merge rules, in order: the tracker key wins (ENG-123, in any letter case), then the PR URL,
 * then the space id. A space linked to a ticket joins it, a PR whose branch is a space's joins
 * that space, failing checks join their PR, and a review request on someone else's PR is its
 * own item.
 */
export type TodayNeed = 'answer' | 'review' | 'fix' | 'start' | 'read';

export interface SourceRef {
  kind: 'card' | 'work_item' | 'pr' | 'check' | 'space' | 'queue' | 'message';
  id: string;
  label?: string;
  url?: string;
}

export interface TodayItem {
  /** A tracker key, else `pr:<url>`, else `space:<id>`, `queue:<id>` or `card:<id>`. */
  key: string;
  title: string;
  projectId?: string;
  needs: TodayNeed;
  blocking: boolean;
  /** When it started needing you. */
  since: number;
  /** When something last happened to it. */
  updatedAt: number;
  sources: SourceRef[];
  /** A review request on someone else's PR. */
  reviewRequest?: boolean;
  /** Its space, when it has one. */
  spaceId?: string;
  /** A PR link, when it has one. */
  url?: string;
}

export interface ItemInputs {
  cards: readonly {
    id: string;
    kind: string;
    spaceId: string | null;
    title: string;
    blocking: boolean;
    createdAt: number;
  }[];
  spaces: readonly {
    id: string;
    title: string;
    status: string;
    projectId: string;
    branch?: string | null;
    ticket?: string | null;
    updatedAt: number;
  }[];
  workItems: readonly {
    id: string;
    key: string;
    title: string;
    url?: string | null;
    projectId?: string | null;
    statusType?: string | null;
    spaceId?: string | null;
    updatedAt: number;
  }[];
  queue: readonly {
    id: string;
    title: string;
    projectId: string;
    workItemKey?: string | null;
    createdAt: number;
    updatedAt: number;
  }[];
  prs: readonly {
    url: string;
    number: number;
    repo: string;
    title: string;
    branch?: string | null;
    mine: boolean;
    reviewRequested: boolean;
    checks?: 'failing' | 'passing' | 'pending' | null;
    spaceId?: string | null;
    projectId?: string | null;
    updatedAt: number;
    /** When checks started failing, or review was asked. */
    since?: number;
  }[];
  messages?: readonly { id: string; author: string; text: string; at: number; url?: string | null }[];
}

export interface ItemState {
  snoozedUntil?: number | null;
  dismissedAt?: number | null;
}

/** Tracker keys in a text ("ENG-123"), upper-cased, at most 20. */
export function ticketKeys(text: string): string[] {
  const out: string[] = [];
  const re = /\b([A-Za-z][A-Za-z0-9]{0,9})-(\d{1,7})\b/g;
  for (const m of text.slice(0, 20_000).matchAll(re)) {
    const key = `${m[1]!.toUpperCase()}-${m[2]}`;
    if (!out.includes(key)) out.push(key);
    if (out.length >= 20) break;
  }
  return out;
}

const NEED_RANK: Record<TodayNeed, number> = { answer: 0, review: 1, fix: 2, start: 3, read: 4 };

export const normalizePrUrl = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase();
const upper = (key: string) => key.trim().toUpperCase();

interface Draft {
  key: string;
  titles: { rank: number; title: string }[];
  projectId?: string;
  needs?: TodayNeed;
  blocking: boolean;
  since: number;
  updatedAt: number;
  sources: SourceRef[];
  reviewRequest?: boolean;
  spaceId?: string;
  url?: string;
}

/** Builds the day's items. The same input always gives the same order. */
export function buildItems(
  input: ItemInputs,
  state: ReadonlyMap<string, ItemState> = new Map(),
  now = Date.now(),
): TodayItem[] {
  const drafts = new Map<string, Draft>();
  const get = (key: string): Draft => {
    let d = drafts.get(key);
    if (!d) {
      d = { key, titles: [], blocking: false, since: Infinity, updatedAt: 0, sources: [] };
      drafts.set(key, d);
    }
    return d;
  };
  const need = (d: Draft, n: TodayNeed, since: number, updatedAt: number) => {
    if (d.needs === undefined || NEED_RANK[n] < NEED_RANK[d.needs]) d.needs = n;
    d.since = Math.min(d.since, since);
    d.updatedAt = Math.max(d.updatedAt, updatedAt);
  };
  const title = (d: Draft, rank: number, t: string) => {
    if (t.trim()) d.titles.push({ rank, title: t.trim() });
  };

  // Spaces first, so PRs and cards find them.
  const spaceKey = new Map<string, string>();
  const branchKey = new Map<string, string>();
  const liveSpaces = input.spaces.filter((s) => s.status !== 'archived' && s.status !== 'done');
  for (const s of liveSpaces) {
    const key = s.ticket ? upper(s.ticket) : `space:${s.id}`;
    spaceKey.set(s.id, key);
    if (s.branch) branchKey.set(s.branch, key);
  }
  for (const s of liveSpaces) {
    const d = get(spaceKey.get(s.id)!);
    title(d, 1, s.title);
    d.projectId ??= s.projectId;
    d.spaceId ??= s.id;
    d.sources.push({ kind: 'space', id: s.id, label: s.title });
    if (s.status === 'in_review') need(d, 'review', s.updatedAt, s.updatedAt);
    else if (s.status === 'ready') need(d, 'start', s.updatedAt, s.updatedAt);
    else if (s.status === 'blocked') need(d, 'fix', s.updatedAt, s.updatedAt);
    else d.updatedAt = Math.max(d.updatedAt, s.updatedAt);
  }

  for (const w of input.workItems) {
    if (w.statusType === 'done' || w.statusType === 'canceled') continue;
    const key = upper(w.key);
    const d = get(key);
    title(d, 0, w.title);
    if (w.projectId) d.projectId ??= w.projectId;
    if (w.spaceId) d.spaceId ??= w.spaceId;
    d.sources.push({ kind: 'work_item', id: w.id, label: key, ...(w.url ? { url: w.url } : {}) });
    // Assigned and not started, or nothing else said what it needs.
    if (!w.spaceId && w.statusType !== 'started' && w.statusType !== 'review')
      need(d, 'start', w.updatedAt, w.updatedAt);
    else d.updatedAt = Math.max(d.updatedAt, w.updatedAt);
  }

  for (const q of input.queue) {
    const key = q.workItemKey ? upper(q.workItemKey) : `queue:${q.id}`;
    const d = get(key);
    title(d, 2, q.title);
    d.projectId ??= q.projectId;
    d.sources.push({ kind: 'queue', id: q.id, label: q.title });
    need(d, 'start', q.createdAt, q.updatedAt);
  }

  for (const pr of input.prs) {
    const url = normalizePrUrl(pr.url);
    let key: string;
    if (pr.mine) {
      const fromTitle = ticketKeys(`${pr.title} ${pr.branch ?? ''}`)[0];
      key =
        (pr.spaceId && spaceKey.get(pr.spaceId)) ||
        (pr.branch && branchKey.get(pr.branch)) ||
        (fromTitle && drafts.has(fromTitle) ? fromTitle : undefined) ||
        `pr:${url}`;
    } else key = `pr:${url}`;
    const d = get(key);
    title(d, 3, pr.title);
    if (pr.projectId) d.projectId ??= pr.projectId;
    d.url ??= pr.url;
    d.sources.push({ kind: 'pr', id: url, label: `${pr.repo}#${pr.number}`, url: pr.url });
    const since = pr.since ?? pr.updatedAt;
    if (!pr.mine && pr.reviewRequested) {
      d.reviewRequest = true;
      need(d, 'review', since, pr.updatedAt);
    }
    if (pr.mine && pr.checks === 'failing') {
      d.sources.push({ kind: 'check', id: `${url}#checks`, label: 'Checks failing', url: pr.url });
      need(d, 'fix', since, pr.updatedAt);
    } else d.updatedAt = Math.max(d.updatedAt, pr.updatedAt);
  }

  for (const c of input.cards) {
    const key = c.spaceId ? (spaceKey.get(c.spaceId) ?? `space:${c.spaceId}`) : `card:${c.id}`;
    const d = get(key);
    title(d, c.spaceId ? 5 : 1, c.title);
    if (c.spaceId) d.spaceId ??= c.spaceId;
    d.sources.push({ kind: 'card', id: c.id, label: c.title });
    if (c.blocking) d.blocking = true;
    need(d, c.kind === 'watch' ? 'read' : 'answer', c.createdAt, c.createdAt);
  }

  for (const m of input.messages ?? []) {
    const keys = ticketKeys(m.text);
    const key = keys.find((k) => drafts.has(k)) ?? `message:${m.id}`;
    const d = get(key);
    title(d, 6, `${m.author}: ${m.text.replace(/\s+/g, ' ').slice(0, 80)}`);
    d.sources.push({ kind: 'message', id: m.id, label: m.author, ...(m.url ? { url: m.url } : {}) });
    need(d, 'answer', m.at, m.at);
  }

  const items: TodayItem[] = [];
  for (const d of drafts.values()) {
    if (!d.needs) continue; // Nothing here needs you (a space that is working away).
    const s = state.get(d.key);
    if (s?.snoozedUntil && s.snoozedUntil > now) continue;
    if (s?.dismissedAt && d.updatedAt <= s.dismissedAt) continue;
    const best = [...d.titles].sort((a, b) => a.rank - b.rank)[0];
    items.push({
      key: d.key,
      title: best?.title ?? d.key,
      ...(d.projectId ? { projectId: d.projectId } : {}),
      needs: d.needs,
      blocking: d.blocking,
      since: Number.isFinite(d.since) ? d.since : d.updatedAt,
      updatedAt: d.updatedAt,
      sources: d.sources,
      ...(d.reviewRequest ? { reviewRequest: true } : {}),
      ...(d.spaceId ? { spaceId: d.spaceId } : {}),
      ...(d.url ? { url: d.url } : {}),
    });
  }
  return sortItems(items);
}

/** Blocking first, then review requests by age, then failing checks on your PRs, then the rest. */
export function sortItems(items: TodayItem[]): TodayItem[] {
  const group = (i: TodayItem) => (i.blocking ? 0 : i.reviewRequest ? 1 : i.needs === 'fix' ? 2 : 3);
  return items.sort((a, b) => group(a) - group(b) || a.since - b.since || a.key.localeCompare(b.key));
}

/** What an item needs, as a short label. */
export const NEED_LABEL: Record<TodayNeed, string> = {
  answer: 'Answer',
  review: 'Review',
  fix: 'Fix',
  start: 'Start',
  read: 'Read',
};
