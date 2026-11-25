/**
 * What each view shows, read from the daemon: a few summary lines and sections of rows. Each
 * row carries the context its actions need (its space, its PR, its card).
 */
import type { Daemon } from './daemon';
import type { Context } from './form';
import type { ViewId } from './keymap';

export type Tone = 'ok' | 'warn' | 'bad' | 'dim' | 'accent';

export interface Row {
  id: string;
  label: string;
  meta?: string;
  tone?: Tone;
  context: Context;
  /** Shown with Enter. */
  detail?: unknown;
}

export interface Section {
  title: string;
  rows: Row[];
  /** Shown when there are no rows. */
  empty: string;
}

export interface Line {
  text: string;
  tone?: Tone;
}

export interface ViewData {
  lines: Line[];
  sections: Section[];
}

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);
const join = (...parts: unknown[]) => parts.map(str).filter(Boolean).join(', ');
/** A ticket's key and title, side by side. */
const keyed = (...parts: unknown[]) => parts.map(str).filter(Boolean).join(' ');

/** A read that may fail (a feature that is off, no governor): the reason, for the view to show. */
async function read<T>(daemon: Daemon, path: string, input?: unknown): Promise<T | Error> {
  try {
    return (await daemon.call(path, input)) as T;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

const failed = (e: Error): Line => ({ text: e.message, tone: 'warn' });

export const SPACE_STATES: Record<string, { label: string; tone?: Tone }> = {
  waiting: { label: 'Needs you', tone: 'warn' },
  blocked: { label: 'Blocked', tone: 'bad' },
  working: { label: 'Working', tone: 'accent' },
  setting_up: { label: 'Setting up', tone: 'accent' },
  new: { label: 'New' },
  ready: { label: 'Ready' },
  paused: { label: 'Paused', tone: 'dim' },
  in_review: { label: 'In review', tone: 'ok' },
  done: { label: 'Done', tone: 'ok' },
  archived: { label: 'Archived', tone: 'dim' },
};

function spaceRow(s: Obj, needs: Record<string, number> = {}): Row {
  const state = SPACE_STATES[str(s.status)] ?? { label: str(s.status) };
  const waiting = needs[str(s.id)];
  return {
    id: `space:${str(s.id)}`,
    label: str(s.title),
    meta: join(state.label, s.branch, s.phase, waiting ? `${waiting} waiting on you` : ''),
    tone: state.tone,
    context: {
      spaceId: str(s.id),
      projectId: str(s.projectId),
      environmentId: str(s.environmentId) || undefined,
      workflowId: str(s.workflowId) || undefined,
    },
    detail: s,
  };
}

function spacesByState(spaces: Obj[], needs: Record<string, number> = {}): Section[] {
  return Object.entries(SPACE_STATES)
    .map(([status, { label }]) => ({
      title: label,
      rows: spaces.filter((s) => s.status === status).map((s) => spaceRow(s, needs)),
      empty: '',
    }))
    .filter((s) => s.rows.length);
}

function vitalsLines(status: Obj | Error): Line[] {
  if (status instanceof Error) return [failed(status)];
  const memory = (status.memory ?? {}) as Obj;
  const slots = (status.slots ?? {}) as Obj;
  // `free` is the share of memory that is free (0–1).
  const free = typeof memory.free === 'number' ? Math.round(memory.free * 100) : null;
  const level = str(memory.level);
  return [
    {
      text: join(
        free === null ? '' : `Memory ${free}% free`,
        level && `pressure ${level}`,
        `slots ${str(slots.used)} of ${str(slots.capacity)} in use`,
        slots.queuePaused ? 'queue paused' : '',
      ),
      tone: level === 'ok' || !level ? undefined : 'warn',
    },
    ...(status.heldBy ? [{ text: `The queue is waiting: ${str(status.heldBy)}`, tone: 'dim' as Tone }] : []),
  ];
}

async function home(daemon: Daemon): Promise<ViewData> {
  const [overview, timeline] = await Promise.all([
    read<Obj>(daemon, 'home.overview'),
    read<Obj>(daemon, 'home.timeline', {}),
  ]);
  const lines: Line[] = [];
  const sections: Section[] = [];
  if (!(timeline instanceof Error)) {
    for (const m of list(timeline.messages).slice(-6)) {
      if (m.kind !== 'user' && m.kind !== 'assistant') continue;
      lines.push({
        text: `${m.kind === 'user' ? 'You' : 'Home'}: ${str(m.text)}`,
        tone: m.kind === 'user' ? 'dim' : undefined,
      });
    }
    if (timeline.running) lines.push({ text: 'Home is answering…', tone: 'accent' });
  } else lines.push(failed(timeline));
  if (overview instanceof Error) return { lines: [...lines, failed(overview)], sections };
  const needs = (overview.needsYou ?? {}) as Obj;
  const vitals = overview.vitals as Obj | null;
  if (vitals) {
    const memory = vitals.memory as Obj | undefined;
    const slots = vitals.slots as Obj | undefined;
    lines.unshift({
      text: join(
        memory && `Memory ${str(memory.freePct)}% free`,
        slots && `slots ${str(slots.used)} of ${str(slots.capacity)}`,
        vitals.costToday !== undefined && `$${Number(vitals.costToday).toFixed(2)} today`,
      ),
    });
  }
  sections.push({
    title: 'Needs you',
    empty: 'Nothing needs you.',
    rows: [
      ...list(needs.home).map((a) => ({
        id: `action:${str(a.actionId)}`,
        label: str(a.title),
        meta: 'Home asks',
        tone: 'warn' as Tone,
        context: { actionId: str(a.actionId) },
        detail: a,
      })),
      ...list(needs.inbox).map((c) => ({
        id: `card:${str(c.cardId)}`,
        label: str(c.title),
        meta: join(c.space, c.kind),
        tone: 'warn' as Tone,
        context: { cardId: str(c.cardId), spaceId: str(c.spaceId) || undefined },
        detail: c,
      })),
      ...list(needs.reviews).map((r) => ({
        id: `review:${str(r.codeReviewId)}`,
        label: str(r.title),
        meta: join(`${str(r.repo)}#${str(r.number)}`, r.author),
        context: { codeReviewId: str(r.codeReviewId) },
        detail: r,
      })),
      ...list(needs.work).map((w) => ({
        id: `work:${str(w.cardId)}`,
        label: keyed(w.key, w.title),
        meta: str(w.why),
        context: {},
        detail: w,
      })),
    ],
  });
  sections.push(...spacesByState(list(overview.spaces)));
  sections.push({
    title: 'Queued',
    empty: '',
    rows: list(overview.queuedItems)
      .filter((q) => q.status === 'queued')
      .map((q) => ({
        id: `queue:${str(q.id)}`,
        label: str(q.title),
        meta: str(q.kind) === 'brief' ? 'Brief' : 'Work item',
        context: { itemId: str(q.id), projectId: str(q.projectId) },
        detail: q,
      })),
  });
  return { lines, sections: sections.filter((s) => s.rows.length || s.empty) };
}

const COLUMNS: Record<string, string> = {
  todo: 'Todo',
  next: 'Queued',
  progress: 'In progress',
  review: 'In review',
  done: 'Done',
};

async function work(daemon: Daemon): Promise<ViewData> {
  const [board, status] = await Promise.all([
    read<Obj>(daemon, 'work.board', {}),
    read<Obj>(daemon, 'governor.status'),
  ]);
  if (board instanceof Error) return { lines: [failed(board)], sections: [] };
  const cards = list(board.cards);
  const lines = status instanceof Error ? [] : vitalsLines(status).slice(0, 1);
  return {
    lines,
    sections: Object.entries(COLUMNS).map(([column, title]) => ({
      title,
      empty: column === 'next' ? 'The queue is empty. Press a to add a brief.' : '',
      rows: cards
        .filter((c) => c.column === column)
        .map((c) => ({
          id: `card:${str(c.id)}`,
          label: keyed(c.key, c.title),
          meta: join(
            c.status,
            c.estimate !== null && c.estimate !== undefined ? `${str(c.estimate)} pt` : '',
            list(c.waitingOn).length ? '↳ after' : '',
          ),
          tone: c.cameBack || c.suggestion ? ('warn' as Tone) : undefined,
          context: {
            workItemId: str(c.workItemId) || undefined,
            itemId: str(c.queueItemId) || undefined,
            spaceId: str(c.spaceId) || undefined,
            projectId: str(c.projectId) || undefined,
            provider: str(c.provider) || undefined,
            toIndex: typeof c.position === 'number' ? c.position : undefined,
          },
          detail: c,
        })),
    })),
  };
}

async function spaces(daemon: Daemon): Promise<ViewData> {
  const [all, needs] = await Promise.all([
    read<Obj[]>(daemon, 'spaces.list', { includeArchived: true }),
    read<Obj>(daemon, 'inbox.needsYou'),
  ]);
  if (all instanceof Error) return { lines: [failed(all)], sections: [] };
  const bySpace = needs instanceof Error ? {} : ((needs.bySpace ?? {}) as Record<string, number>);
  const sections = spacesByState(all, bySpace);
  return {
    lines: [],
    sections: sections.length
      ? sections
      : [{ title: 'Spaces', rows: [], empty: 'No spaces yet. Press n to create one.' }],
  };
}

async function inbox(daemon: Daemon): Promise<ViewData> {
  const cards = await read<Obj[]>(daemon, 'inbox.list', {});
  if (cards instanceof Error) return { lines: [failed(cards)], sections: [] };
  return {
    lines: [],
    sections: [
      {
        title: 'Needs you',
        empty: 'Nothing needs you.',
        rows: cards.map((c) => ({
          id: `card:${str(c.id)}`,
          label: str(c.title),
          meta: join(
            c.kind,
            c.blocking ? 'the agent is waiting' : '',
            list(c.options)
              .map((o, i) => `${i}: ${str(o.label)}`)
              .join(', '),
          ),
          tone: c.blocking ? ('warn' as Tone) : undefined,
          context: {
            cardId: str(c.id),
            spaceId: str(c.spaceId) || undefined,
            choice: typeof c.recommended === 'number' ? c.recommended : undefined,
          },
          detail: c,
        })),
      },
    ],
  };
}

async function reviews(daemon: Daemon): Promise<ViewData> {
  const result = await read<Obj>(daemon, 'codeReview.list', {});
  if (result instanceof Error) return { lines: [failed(result)], sections: [] };
  const items = list(result.items);
  const row = (r: Obj): Row => {
    const verdict = (r.verdict ?? {}) as Obj;
    const size =
      r.additions === null || r.additions === undefined ? '' : `+${str(r.additions)} −${str(r.deletions)}`;
    return {
      id: `review:${str(r.id)}`,
      label: str(r.title),
      meta: join(
        `${str(r.repo)}#${str(r.number)}`,
        r.author,
        size,
        verdict.from === 'posted' ? 'posted' : str(verdict.value),
      ),
      tone: r.isDraft ? 'dim' : undefined,
      context: { codeReviewId: str(r.id), url: str(r.url) },
      detail: r,
    };
  };
  return {
    lines: [],
    sections: [
      {
        title: 'Waiting for you',
        empty: 'No PRs wait for you. Press a to review a PR by link.',
        rows: items.filter((r) => !r.hidden).map(row),
      },
      { title: 'Hidden', empty: '', rows: items.filter((r) => r.hidden).map(row) },
    ],
  };
}

async function activity(daemon: Daemon): Promise<ViewData> {
  const [status, limits, disk, diagnostics] = await Promise.all([
    read<Obj>(daemon, 'governor.status'),
    read<Obj[]>(daemon, 'limits.list'),
    read<Obj>(daemon, 'activity.disk'),
    read<Obj>(daemon, 'diagnostics.status'),
  ]);
  const lines = vitalsLines(status);
  if (!(disk instanceof Error) && disk && typeof disk.total === 'number')
    lines.push({ text: `Disk used by spaces: ${Math.round(Number(disk.total) / 1e6)} MB` });
  // Local diagnostics: only a line while they record (g s starts, g x stops).
  if (!(diagnostics instanceof Error) && diagnostics?.recording === true) {
    const size = Number((diagnostics.size as Obj | undefined)?.bytes ?? 0);
    lines.push({
      text: `Recording diagnostics: ${(size / 1024 / 1024).toFixed(1)} MB, ${str(diagnostics.samples)} samples`,
    });
  }
  const running = status instanceof Error ? [] : list((status.slots as Obj | undefined)?.running);
  return {
    lines,
    sections: [
      {
        title: 'Using a slot',
        empty: 'No space uses a slot.',
        rows: running.map((r) => ({
          id: `slot:${str(r.spaceId)}`,
          label: str(r.title),
          meta: `${str(r.slots)} slot`,
          context: { spaceId: str(r.spaceId) },
          detail: r,
        })),
      },
      {
        title: 'Usage limits',
        empty: '',
        rows: (limits instanceof Error ? [] : limits).map((l) => ({
          id: `limit:${str(l.id)}`,
          label: str(l.provider),
          meta: join(l.kind, l.resetsAt ? `resets ${new Date(Number(l.resetsAt)).toLocaleTimeString()}` : ''),
          tone: 'warn' as Tone,
          context: { provider: str(l.provider) },
          detail: l,
        })),
      },
    ],
  };
}

async function outbox(daemon: Daemon): Promise<ViewData> {
  const [items, travel] = await Promise.all([
    read<Obj[]>(daemon, 'outbox.list', {}),
    read<Obj>(daemon, 'travel.status'),
  ]);
  const lines: Line[] = [];
  if (!(travel instanceof Error) && travel) {
    lines.push({
      text: join(
        travel.offline ? 'Offline: things wait here until you send them' : 'Online',
        travel.lowBandwidth ? 'low bandwidth' : '',
      ),
      tone: travel.offline ? 'warn' : undefined,
    });
  }
  if (items instanceof Error) return { lines: [...lines, failed(items)], sections: [] };
  return {
    lines,
    sections: [
      {
        title: 'Outbox',
        empty: 'Nothing waits to go out.',
        rows: items.map((o) => ({
          id: `outbox:${str(o.id)}`,
          label: str(o.title),
          meta: join(o.state, o.detail, o.lastError),
          tone: o.state === 'failed' || o.state === 'unsure' ? ('bad' as Tone) : undefined,
          context: { id: str(o.id), spaceId: str(o.spaceId) || undefined },
          detail: o,
        })),
      },
    ],
  };
}

async function skills(daemon: Daemon): Promise<ViewData> {
  const installed = await read<Obj[]>(daemon, 'skills.installed');
  if (installed instanceof Error) return { lines: [failed(installed)], sections: [] };
  return {
    lines: [],
    sections: [
      {
        title: 'Installed',
        empty: 'No skills installed. Press i to install one.',
        rows: installed.map((s) => ({
          id: `skill:${str(s.scope)}:${str(s.name)}`,
          label: str(s.name),
          meta: join(s.scope, s.description),
          context: {
            skill: str(s.name),
            scope: str(s.scope) || undefined,
            source: str(s.source) || undefined,
          },
          detail: s,
        })),
      },
    ],
  };
}

async function settings(daemon: Daemon): Promise<ViewData> {
  const [projects, integrations, servers] = await Promise.all([
    read<Obj[]>(daemon, 'projects.list'),
    read<Obj[] | Obj>(daemon, 'integrations.list'),
    read<Obj[] | Obj>(daemon, 'mcp.list'),
  ]);
  const arr = (v: Obj[] | Obj | Error, key: string) =>
    v instanceof Error ? [] : Array.isArray(v) ? v : list(v[key]);
  return {
    lines: projects instanceof Error ? [failed(projects)] : [],
    sections: [
      {
        title: 'Projects',
        empty: 'No projects yet. Press p a to add a repo.',
        rows: (projects instanceof Error ? [] : projects).map((p) => ({
          id: `project:${str(p.id)}`,
          label: str(p.name),
          meta: join(p.repoPath, p.appPath === '.' ? '' : p.appPath),
          context: { projectId: str(p.id) },
          detail: p,
        })),
      },
      {
        title: 'Connections',
        empty: '',
        rows: arr(integrations, 'providers').map((i) => ({
          id: `provider:${str(i.id ?? i.providerId)}`,
          label: str(i.name ?? i.displayName ?? i.id),
          meta: join(i.kind, str(i.state).replace(/_/g, ' ')),
          tone: i.state === 'connected' ? ('ok' as Tone) : ('dim' as Tone),
          context: { providerId: str(i.id ?? i.providerId) },
          detail: i,
        })),
      },
      {
        title: 'MCP servers',
        empty: '',
        rows: arr(servers, 'servers').map((m) => ({
          id: `mcp:${str(m.id)}`,
          label: str(m.displayName ?? m.id),
          meta: join(m.category, m.enabled === false ? 'off' : ''),
          context: { id: str(m.id) },
          detail: m,
        })),
      },
    ],
  };
}

export const LOADERS: Record<ViewId, (daemon: Daemon) => Promise<ViewData>> = {
  home,
  work,
  spaces,
  inbox,
  reviews,
  activity,
  outbox,
  skills,
  settings,
};
