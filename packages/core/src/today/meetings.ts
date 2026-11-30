/**
 * Meeting context (D36.5): what an event is about, from its own text. Tracker keys of connected
 * teams, pull request and issue links, `owner/repo#123`, and the branches of open spaces. Links
 * you add are kept per series, so a weekly meeting remembers them.
 */
import type { CalendarEvent } from '@strukt/providers';
import { createHash } from 'node:crypto';
import { normalizePrUrl, ticketKeys } from './items';

export interface MeetingLink {
  /** A tracker key, `pr:<url>`, `issue:<owner/repo#n>` or `space:<id>`. */
  ref: string;
  kind: 'ticket' | 'pr' | 'issue' | 'space';
  label: string;
  url?: string;
  addedBy: 'auto' | 'you';
}

export interface LinkContext {
  /** Key prefixes of connected tracker teams ("ENG"). A key from another team isn't linked. */
  teams: readonly string[];
  spaces: readonly { id: string; title: string; branch?: string | null; ticket?: string | null }[];
  /** Links you added for this meeting (its series, or the event). */
  added?: readonly { ref: string }[];
}

/** A short ref for an occurrence, safe in an app route (`meeting/<ref>`) and a notification id. */
export const meetingRef = (uid: string) => createHash('sha256').update(uid).digest('hex').slice(0, 16);

/** The key links are kept under: the series, else the event. */
export const meetingKey = (e: Pick<CalendarEvent, 'uid' | 'seriesUid'>) => e.seriesUid ?? e.uid;

const GITHUB = /https:\/\/github\.com\/([\w.-]{1,100})\/([\w.-]{1,100})\/(pull|issues)\/(\d{1,9})/g;
const SHORT = /(?:^|[\s(,])([\w.-]{1,100})\/([\w.-]{1,100})#(\d{1,9})\b/g;

/** Splits text into tokens for branch matching: whitespace and punctuation that never sits in a branch. */
function tokens(text: string): Set<string> {
  const out = new Set<string>();
  let cur = '';
  for (const ch of text) {
    if (' \t\n\r,;()[]{}<>"\'`'.includes(ch)) {
      if (cur) out.add(cur.replace(/[.:!?]+$/, ''));
      cur = '';
    } else cur += ch;
  }
  if (cur) out.add(cur.replace(/[.:!?]+$/, ''));
  return out;
}

/** Everything an event links to, found links first and yours after. No duplicates. */
export function linkMeeting(
  event: Pick<CalendarEvent, 'title' | 'description' | 'location'>,
  ctx: LinkContext,
): MeetingLink[] {
  const text = [event.title, event.description ?? '', event.location ?? ''].join('\n').slice(0, 20_000);
  const teams = new Set(ctx.teams.map((t) => t.toUpperCase()));
  const out = new Map<string, MeetingLink>();
  const add = (l: MeetingLink) => {
    if (!out.has(l.ref)) out.set(l.ref, l);
  };

  for (const m of text.matchAll(GITHUB)) {
    const [url, owner, repo, kind, n] = m as unknown as [string, string, string, string, string];
    if (kind === 'pull')
      add({
        ref: `pr:${normalizePrUrl(url)}`,
        kind: 'pr',
        label: `${owner}/${repo}#${n}`,
        url,
        addedBy: 'auto',
      });
    else
      add({
        ref: `issue:${owner}/${repo}#${n}`.toLowerCase(),
        kind: 'issue',
        label: `${owner}/${repo}#${n}`,
        url,
        addedBy: 'auto',
      });
  }
  for (const m of text.matchAll(SHORT)) {
    const [, owner, repo, n] = m as unknown as [string, string, string, string];
    const ref = `issue:${owner}/${repo}#${n}`.toLowerCase();
    // A pull request link already names it.
    if ([...out.values()].some((l) => l.label.toLowerCase() === `${owner}/${repo}#${n}`.toLowerCase()))
      continue;
    add({
      ref,
      kind: 'issue',
      label: `${owner}/${repo}#${n}`,
      url: `https://github.com/${owner}/${repo}/issues/${n}`,
      addedBy: 'auto',
    });
  }
  for (const key of ticketKeys(text)) {
    if (!teams.has(key.split('-')[0]!)) continue;
    add({ ref: key, kind: 'ticket', label: key, addedBy: 'auto' });
  }
  const words = tokens(text);
  for (const s of ctx.spaces) {
    if (s.branch && s.branch.length >= 4 && words.has(s.branch)) {
      add({
        ref: s.ticket ? s.ticket.toUpperCase() : `space:${s.id}`,
        kind: s.ticket ? 'ticket' : 'space',
        label: s.ticket ?? s.title,
        addedBy: 'auto',
      });
    }
  }
  for (const a of ctx.added ?? []) {
    if (out.has(a.ref)) {
      out.get(a.ref)!.addedBy = 'you';
      continue;
    }
    const kind: MeetingLink['kind'] = a.ref.startsWith('pr:')
      ? 'pr'
      : a.ref.startsWith('issue:')
        ? 'issue'
        : a.ref.startsWith('space:')
          ? 'space'
          : 'ticket';
    const space = kind === 'space' ? ctx.spaces.find((s) => `space:${s.id}` === a.ref) : undefined;
    add({
      ref: a.ref,
      kind,
      label: space?.title ?? a.ref.replace(/^(pr|issue|space):/, ''),
      ...(kind === 'pr' ? { url: a.ref.slice(3) } : {}),
      addedBy: 'you',
    });
  }
  return [...out.values()].slice(0, 30);
}

/** The meeting that is next, or happening now, among busy timed events. */
export function nextMeeting(events: readonly CalendarEvent[], now: number): CalendarEvent | undefined {
  return events
    .filter((e) => !e.allDay && !e.cancelled && e.myResponse !== 'declined' && e.end > now)
    .sort((a, b) => a.start - b.start)[0];
}
