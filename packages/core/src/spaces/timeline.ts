/**
 * A space's timeline in plain words (the space Overview): what happened to it, newest first,
 * read from the event log. Only events a person cares about are told. Turns, check starts
 * and other noise are left out.
 */
import type { EventRow, EventStore, Json } from '@strukt/db';
import { z } from 'zod';

export const SpaceTimelineInput = z.object({
  spaceId: z.string().min(1),
  /** How many moments to return. Default 30. */
  limit: z.number().int().min(1).max(200).default(30),
});

export type MomentTone = 'ok' | 'warn' | 'bad' | 'info';

export interface Moment {
  seq: number;
  at: number;
  type: string;
  text: string;
  tone: MomentTone;
}

const str = (v: Json | undefined) => (typeof v === 'string' ? v : '');
const num = (v: Json | undefined) => (typeof v === 'number' ? v : null);
const sha7 = (v: Json | undefined) => str(v).slice(0, 7);

const STATUS_TEXT: Partial<Record<string, [string, MomentTone]>> = {
  ready: ['Ready to work', 'info'],
  working: ['Started working', 'info'],
  waiting: ['Waiting for you', 'warn'],
  paused: ['Paused', 'warn'],
  in_review: ['Sent for review', 'ok'],
  done: ['Done', 'ok'],
  blocked: ['Setup failed', 'bad'],
};

/** One event as a moment, or null when it isn't worth telling. */
export function describeSpaceEvent(e: EventRow): Omit<Moment, 'seq' | 'at' | 'type'> | null {
  const d = e.data;
  switch (e.type) {
    case 'space.created':
      return { text: 'Space created', tone: 'info' };
    case 'space.status_changed': {
      const s = STATUS_TEXT[str(d.to)];
      return s ? { text: s[0], tone: s[1] } : null;
    }
    case 'space.archived':
      return { text: 'Archived', tone: 'info' };
    case 'space.restored':
      return { text: 'Restored', tone: 'info' };
    case 'space.renamed':
      return { text: str(d.to) ? `Renamed to "${str(d.to)}"` : 'Renamed', tone: 'info' };
    case 'space.ticket_linked':
      return { text: str(d.ticket) ? `Linked ${str(d.ticket)}` : 'Ticket unlinked', tone: 'info' };
    case 'space.pushed':
      return { text: `Pushed ${sha7(d.sha)}`, tone: 'ok' };
    case 'space.rebased':
      return { text: 'Rebased onto its base branch', tone: 'info' };
    case 'space.base_changed':
      return { text: 'Base branch changed', tone: 'info' };
    case 'space.squashed':
      return { text: 'Squashed into one commit', tone: 'info' };
    case 'space.ports_moved':
      return { text: 'Ports moved', tone: 'info' };
    case 'space.first_prompt_failed':
      return { text: 'The first message could not start', tone: 'bad' };
    case 'chapter.started': {
      const seq = num(d.seq);
      const title = str(d.title);
      const name = seq ? `Chapter ${seq}` : 'A new chapter';
      return {
        text: title && title !== name ? `${name} started: ${title}` : `${name} started`,
        tone: 'info',
      };
    }
    case 'checks.finished': {
      const at = sha7(d.sha);
      const where = at ? ` at ${at}` : '';
      if (d.status === 'passed') return { text: `Checks passed${where}`, tone: 'ok' };
      if (d.status === 'failed') return { text: `Checks failed${where}`, tone: 'bad' };
      if (d.status === 'stopped') return null;
      return { text: `Checks did not finish${where}`, tone: 'warn' };
    }
    case 'review.finished': {
      if (d.ok === false) return { text: 'The AI review failed', tone: 'bad' };
      const n = num(d.findings) ?? 0;
      return n
        ? { text: `AI review found ${n} thing${n === 1 ? '' : 's'} to look at`, tone: 'warn' }
        : { text: 'AI review found nothing', tone: 'ok' };
    }
    case 'workflow.plan_approved':
      return { text: 'Plan approved', tone: 'ok' };
    case 'pr.opened': {
      const n = num(d.number);
      return { text: `Opened ${d.draft === false ? 'PR' : 'draft PR'}${n ? ` #${n}` : ''}`, tone: 'ok' };
    }
    case 'pr.merged':
    case 'pr.closed': {
      const n = num(d.number);
      return {
        text: `${n ? `#${n}` : 'The PR'} ${e.type === 'pr.merged' ? 'merged' : 'was closed'}`,
        tone: 'ok',
      };
    }
    case 'space.iteration_started': {
      const iteration = num(d.iteration);
      const branch = str(d.branch);
      const moved = branch && branch !== str(d.previousBranch);
      return {
        text: `Iteration ${iteration ?? 'another'} started${moved ? ` on ${branch}` : ''}`,
        tone: 'info',
      };
    }
    case 'pr.marked_ready':
      return { text: 'PR marked ready for review', tone: 'ok' };
    case 'pr.retargeted':
      return {
        text: str(d.onto) ? `PR moved onto ${str(d.onto)}` : 'PR moved onto a new base',
        tone: 'info',
      };
    case 'governor.froze':
      return { text: `Paused ${str(d.label) || 'a process'} to free memory`, tone: 'warn' };
    case 'governor.resumed':
      return { text: `Resumed ${str(d.label) || 'a process'}`, tone: 'info' };
    case 'governor.killed':
      return { text: `Stopped ${str(d.label) || 'a process'} to keep the Mac responsive`, tone: 'bad' };
    case 'governor.terminals_heavy':
      return { text: 'Its terminals used a lot of memory', tone: 'warn' };
    case 'ai.rolled_back':
      return { text: 'Changes from an earlier attempt were reverted', tone: 'info' };
    default:
      return null;
  }
}

/** The space's latest moments, newest first. */
export function spaceTimeline(events: EventStore, input: z.input<typeof SpaceTimelineInput>): Moment[] {
  const { spaceId, limit } = SpaceTimelineInput.parse(input);
  const out: Moment[] = [];
  // Read a few pages back, since many events (turns, check starts) aren't told.
  let before: number | undefined;
  for (let page = 0; page < 5 && out.length < limit; page++) {
    const rows = events.list({
      subjectType: 'space',
      subjectId: spaceId,
      newest: true,
      limit: 300,
      ...(before === undefined ? {} : { before }),
    });
    if (!rows.length) break;
    for (const r of rows) {
      const m = describeSpaceEvent(r);
      if (m) out.push({ seq: r.seq, at: r.at, type: r.type, ...m });
      if (out.length >= limit) break;
    }
    before = rows.at(-1)!.seq;
    if (rows.length < 300) break;
  }
  return out;
}
