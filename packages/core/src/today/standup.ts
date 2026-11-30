/**
 * The standup (D36.6): Done, In progress, Blocked and Next since the last work day. Written from
 * the event log and what is open now. Copied only, never posted.
 */
import { ticketKeys } from './items';

export interface StandupLine {
  title: string;
  /** A ticket key, when it has one. */
  key?: string;
  /** A PR number, when it has one. */
  pr?: number;
  /** Why it is blocked. */
  reason?: string;
}

export interface StandupFacts {
  done: StandupLine[];
  inProgress: StandupLine[];
  blocked: StandupLine[];
  next?: StandupLine;
}

export type StandupFormat = 'plain' | 'markdown' | 'chat';

export interface StandupEvent {
  type: string;
  subjectId: string | null;
  data: Record<string, unknown>;
}

export interface StandupLookups {
  space: (id: string) => { title: string; ticket?: string | null; status: string } | undefined;
  workItem?: (id: string) => { key: string; title: string } | undefined;
  /** Spaces open now, for In progress and Blocked. */
  open: readonly {
    id: string;
    title: string;
    ticket?: string | null;
    status: string;
    prNumber?: number | null;
  }[];
  /** Cards an agent waits on, by space. */
  waitingOn?: (spaceId: string) => string | undefined;
}

const lineOf = (s: { title: string; ticket?: string | null }, pr?: number): StandupLine => ({
  title: s.title,
  ...(s.ticket ? { key: s.ticket.toUpperCase() } : {}),
  ...(pr ? { pr } : {}),
});

/** What moved, from events since the last standup. */
export function standupFacts(
  events: readonly StandupEvent[],
  lookups: StandupLookups,
  next?: StandupLine,
): StandupFacts {
  const done = new Map<string, StandupLine>();
  const prOf = new Map<string, number>();
  for (const e of events) {
    const id = e.subjectId;
    if (!id) continue;
    if ((e.type === 'pr.opened' || e.type === 'pr.merged') && typeof e.data.number === 'number')
      prOf.set(id, e.data.number);
  }
  for (const e of events) {
    const id = e.subjectId;
    if (!id) continue;
    if (e.type === 'space.status_changed' && (e.data.to === 'done' || e.data.to === 'in_review')) {
      const s = lookups.space(id);
      if (s)
        done.set(`space:${id}`, {
          ...lineOf(s, prOf.get(id)),
          ...(e.data.to === 'in_review' ? { reason: 'in review' } : {}),
        });
    } else if (e.type === 'pr.merged') {
      const s = lookups.space(id);
      if (s) done.set(`space:${id}`, lineOf(s, prOf.get(id)));
    } else if (e.type === 'review.finished') {
      const s = lookups.space(id);
      if (s && !done.has(`space:${id}`)) done.set(`review:${id}`, { title: `Reviewed ${s.title}` });
    } else if (
      e.type === 'work.status_moved' &&
      /done|complete|closed|merged/i.test(String(e.data.to ?? ''))
    ) {
      const w = lookups.workItem?.(id);
      if (w && ![...done.values()].some((l) => l.key === w.key.toUpperCase()))
        done.set(`work:${id}`, { title: w.title, key: w.key.toUpperCase() });
    }
  }
  const doneKeys = new Set(done.keys());
  const inProgress: StandupLine[] = [];
  const blocked: StandupLine[] = [];
  for (const s of lookups.open) {
    if (doneKeys.has(`space:${s.id}`)) continue;
    const waiting = lookups.waitingOn?.(s.id);
    if (s.status === 'blocked' || waiting)
      blocked.push({ ...lineOf(s, s.prNumber ?? undefined), reason: waiting ?? 'setup failed' });
    else if (
      s.status === 'working' ||
      s.status === 'waiting' ||
      s.status === 'paused' ||
      s.status === 'ready'
    )
      inProgress.push(lineOf(s, s.prNumber ?? undefined));
  }
  return { done: [...done.values()], inProgress, blocked, ...(next ? { next } : {}) };
}

const label = (l: StandupLine) => {
  const tags = [l.key, l.pr ? `#${l.pr}` : undefined].filter(Boolean).join(' ');
  const title =
    l.key && l.title.toUpperCase().startsWith(l.key)
      ? l.title.slice(l.key.length).replace(/^[\s:–-]+/, '')
      : l.title;
  return `${tags ? `${tags} ` : ''}${title}${l.reason ? ` (${l.reason})` : ''}`;
};

/** The draft in one of three formats. */
export function formatStandup(facts: StandupFacts, format: StandupFormat): string {
  const sections: [string, StandupLine[]][] = [
    ['Done', facts.done],
    ['In progress', facts.inProgress],
    ['Blocked', facts.blocked],
    ['Next', facts.next ? [facts.next] : []],
  ];
  const filled = sections.filter(([, lines]) => lines.length);
  if (!filled.length)
    return format === 'markdown'
      ? '_Nothing moved since the last standup._'
      : 'Nothing moved since the last standup.';
  if (format === 'chat')
    return filled.map(([h, lines]) => `*${h}*\n${lines.map((l) => `• ${label(l)}`).join('\n')}`).join('\n');
  if (format === 'markdown')
    return filled
      .map(([h, lines]) => `**${h}**\n${lines.map((l) => `- ${label(l)}`).join('\n')}`)
      .join('\n\n');
  return filled.map(([h, lines]) => `${h}\n${lines.map((l) => `- ${label(l)}`).join('\n')}`).join('\n\n');
}

/** Ticket keys and PR numbers in a text. */
export function factsIn(text: string): { keys: Set<string>; prs: Set<string> } {
  const prs = new Set<string>();
  for (const m of text.matchAll(/#(\d{1,9})\b/g)) prs.add(m[1]!);
  return { keys: new Set(ticketKeys(text)), prs };
}

/**
 * Checks an AI polish pass: it may reword, never add. Every ticket key and PR number in the
 * answer must be in the plain draft, or the plain draft is kept.
 */
export function acceptPolish(plain: string, polished: string): boolean {
  const a = factsIn(plain);
  const b = factsIn(polished);
  if (!polished.trim() || polished.length > plain.length * 3 + 500) return false;
  for (const k of b.keys) if (!a.keys.has(k)) return false;
  for (const p of b.prs) if (!a.prs.has(p)) return false;
  return true;
}

/** The prompt for the polish pass: the draft as quoted data. */
export function polishPrompt(plain: string): string {
  return [
    'Make this standup read well for a team chat. Keep every section and every item. Never add a ticket, PR, name or fact that is not in it. Plain words, no semicolons. Answer with the standup only.',
    '',
    ...plain.split('\n').map((l) => `> ${l}`),
  ].join('\n');
}
