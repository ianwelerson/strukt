/**
 * The compact snapshot that prefixes every message to Home (D12.2): projects, spaces, Work per
 * provider, reviews waiting, the Inbox, the queue, slots and memory. A feature that is off is
 * left out of it.
 */
import type { Card, Core, ProjectSummary } from '@strukt/core';
import type { Space } from '@strukt/db';
import type { FeatureId } from '@strukt/shared';
import { basename } from 'node:path';

/** Memory and slots, from the governor when it runs. */
export interface Vitals {
  memory?: { freePct: number; level: string };
  slots?: { used: number; capacity: number; mode: string };
  /** Estimated AI cost today, in dollars. */
  costToday?: number;
}

export interface SnapshotDeps {
  core: Core;
  features: (id: FeatureId) => boolean;
  vitals?: () => Vitals | null;
  now?: () => number;
}

/** Statuses of spaces that are still in play. */
const ACTIVE: Space['status'][] = [
  'new',
  'setting_up',
  'ready',
  'blocked',
  'working',
  'waiting',
  'paused',
  'in_review',
];

export const projectLabel = (p: ProjectSummary) =>
  p.appPath === '.' ? p.name : `${p.name} (${basename(p.repoPath)}/${p.appPath})`;

const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Everything that waits on you right now: open Inbox cards, reviews and new Work items. */
export interface NeedsYou {
  inbox: {
    cardId: string;
    kind: Card['kind'];
    title: string;
    spaceId: string | null;
    space: string | null;
    /** A card about a project, not a space: what it is about (`workflow_removed`) and the project. */
    about?: string;
    projectId?: string;
  }[];
  reviews: { codeReviewId: string; repo: string; number: number; title: string; author: string | null }[];
  work: {
    cardId: string;
    provider: string | null;
    key: string | null;
    title: string;
    priority?: string | null;
    why: string;
  }[];
  /** Cards Home showed you that you haven't answered. */
  home: { actionId: string; title: string }[];
}

export function needsYou(
  deps: Pick<SnapshotDeps, 'core' | 'features'>,
  homeCards: { actionId: string; title: string }[] = [],
): NeedsYou {
  const { core, features } = deps;
  const spaces = new Map(core.spaces.list({ includeArchived: true }).map((s) => [s.id, s.title]));
  const inbox = core.inbox.list({}).map((c) => ({
    cardId: c.id,
    kind: c.kind,
    title: c.title,
    spaceId: c.spaceId,
    space: c.spaceId ? (spaces.get(c.spaceId) ?? null) : null,
    ...(typeof c.subject?.kind === 'string' ? { about: c.subject.kind } : {}),
    ...(typeof c.subject?.projectId === 'string' ? { projectId: c.subject.projectId } : {}),
  }));
  const reviews = features('reviews')
    ? core.codeReview
        .list({})
        .items.filter((r) => r.state === 'open' && !r.hidden && r.verdict.from !== 'posted')
        .map((r) => ({
          codeReviewId: r.id,
          repo: r.repo,
          number: r.number,
          title: r.title,
          author: r.author ?? null,
        }))
    : [];
  const work = features('work')
    ? core.work
        .board({})
        .cards.filter(
          (c) => (c.column === 'todo' && c.workItemId && !c.spaceId) || c.suggestion || c.cameBack,
        )
        .map((c) => ({
          cardId: c.id,
          provider: c.provider,
          key: c.key,
          title: c.title,
          priority: c.priority?.name ?? null,
          why: c.cameBack
            ? 'Its status went back after the work was done.'
            : c.suggestion
              ? `Suggested move to ${c.suggestion.name}: ${c.suggestion.reason}`
              : 'Assigned to you, not started.',
        }))
    : [];
  return { inbox, reviews, work, home: homeCards };
}

/** What a project chat's snapshot adds: its usage, read before the message is sent. */
export interface ProjectScope {
  projectId: string;
  usage?: { todayUsd: number; monthUsd: number };
  /** MCP servers the project can use, with their status. */
  servers?: { id: string; name: string; status: string }[];
}

/** A project chat's snapshot (D18.4): one project, smaller than Home's. */
function projectSnapshot(
  deps: SnapshotDeps,
  scope: ProjectScope,
  homeCards: { actionId: string; title: string }[],
  lines: string[],
): string {
  const { core, features } = deps;
  const project = core.projects.summary(scope.projectId);
  const others = core.projects.list().filter((p) => p.id !== project.id);
  lines.push(`Project: ${projectLabel(project)} [${project.id}], default branch ${project.defaultBranch}`);
  if (others.length)
    lines.push(
      `Other projects (only when the user names one): ${others.map((p) => `${p.name} [${p.id}]`).join('; ')}`,
    );
  const envs = core.environments.list({ projectId: project.id });
  lines.push(
    `Environments: ${envs.map((e) => `${e.name} (base ${e.baseBranch}${e.url ? `, ${e.url}` : ''})`).join('; ') || 'Main'}`,
  );
  const all = core.spaces.list({ projectId: project.id });
  const spaces = all.filter((s) => ACTIVE.includes(s.status));
  lines.push(`Spaces (${spaces.length} open, ${all.length - spaces.length} done or archived):`);
  for (const s of spaces.slice(0, 30))
    lines.push(
      `- "${clip(s.title)}" [${s.id}], ${s.status}${s.phase ? `, ${s.phase}` : ''}, ${s.branch}${s.ticket ? `, ${s.ticket.key}` : ''}`,
    );
  if (features('work')) {
    const queued = core.queue.list({}).filter((q) => q.projectId === project.id);
    lines.push(
      `Queued for this project: ${queued.length ? queued.map((q) => `"${clip(q.title, 50)}"`).join('; ') : 'nothing'}`,
    );
  }
  const ids = new Set(all.map((s) => s.id));
  const need = needsYou(deps, homeCards);
  const inbox = need.inbox.filter((c) => c.spaceId && ids.has(c.spaceId));
  lines.push(
    `Inbox: ${inbox.length} open${
      inbox.length
        ? ` (${inbox
            .slice(0, 8)
            .map((c) => `${c.kind} in "${clip(c.space ?? '', 40)}": "${clip(c.title, 60)}"`)
            .join('; ')})`
        : ''
    }`,
  );
  if (scope.usage)
    lines.push(
      `AI cost: today $${scope.usage.todayUsd.toFixed(2)}, last 30 days $${scope.usage.monthUsd.toFixed(2)}`,
    );
  if (scope.servers)
    lines.push(
      `MCP servers: ${scope.servers.length ? scope.servers.map((m) => `${m.name} [${m.id}] ${m.status}`).join('; ') : 'none'}`,
    );
  if (need.home.length)
    lines.push(`Your cards waiting for the user: ${need.home.map((c) => `"${c.title}"`).join('; ')}`);
  return lines.join('\n');
}

/** The snapshot as compact text for the model. */
export function buildSnapshot(
  deps: SnapshotDeps,
  extra: { homeCards?: { actionId: string; title: string }[]; project?: ProjectScope } = {},
): string {
  const { core, features } = deps;
  const at = new Date(deps.now?.() ?? Date.now());
  const lines: string[] = [];
  const pad = (n: number) => String(n).padStart(2, '0');
  lines.push(
    `Now: ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())} (${at.toLocaleDateString('en-US', { weekday: 'short' })})`,
  );
  if (extra.project) return projectSnapshot(deps, extra.project, extra.homeCards ?? [], lines);

  const projects = core.projects.list();
  const names = new Map(projects.map((p) => [p.id, p.name]));
  lines.push(
    projects.length
      ? `Projects: ${projects.map((p) => `${projectLabel(p)} [${p.id}]`).join('; ')}`
      : 'Projects: none yet',
  );

  const spaces = core.spaces.list({}).filter((s) => ACTIVE.includes(s.status));
  lines.push(`Spaces (${spaces.length}):`);
  for (const s of spaces.slice(0, 40))
    lines.push(
      `- "${clip(s.title)}" [${s.id}] ${names.get(s.projectId) ?? '?'}, ${s.status}${s.phase ? `, ${s.phase}` : ''}, ${s.branch}${s.stackedOn ? ` (stacked)` : ''}${s.ticket ? `, ${s.ticket.key}` : ''}`,
    );
  if (spaces.length > 40) lines.push(`- … and ${spaces.length - 40} more`);

  const need = needsYou(deps, extra.homeCards);
  if (features('work')) {
    const board = core.work.board({});
    const per = Object.entries(board.counts)
      .map(([provider, n]) => `${provider === 'none' ? 'no ticket' : provider} ${n}`)
      .join(', ');
    const queuedItems = board.cards.filter((c) => c.column === 'next').length;
    lines.push(
      `Work: ${per || 'nothing assigned'}; Queued ${queuedItems}${board.paused ? ' (queue paused)' : ''}`,
    );
    if (need.work.length)
      lines.push(
        `Work for you: ${need.work
          .slice(0, 10)
          .map((w) => `${w.key ?? w.title} "${clip(w.title, 50)}"${w.priority ? ` (${w.priority})` : ''}`)
          .join('; ')}`,
      );
  }
  if (features('reviews'))
    lines.push(
      `Reviews waiting: ${need.reviews.length}${
        need.reviews.length
          ? ` (${need.reviews
              .slice(0, 8)
              .map((r) => `${r.repo}#${r.number} "${clip(r.title, 50)}"`)
              .join('; ')})`
          : ''
      }`,
    );
  lines.push(
    `Inbox: ${need.inbox.length} open${
      need.inbox.length
        ? ` (${need.inbox
            .slice(0, 8)
            .map((c) => `${c.kind} in ${c.space ? `"${clip(c.space, 40)}"` : 'Home'}: "${clip(c.title, 60)}"`)
            .join('; ')})`
        : ''
    }`,
  );
  if (need.home.length)
    lines.push(`Your cards waiting for the user: ${need.home.map((c) => `"${c.title}"`).join('; ')}`);

  const v = deps.vitals?.();
  if (v?.slots) lines.push(`Slots: ${v.slots.used} / ${v.slots.capacity} (${v.slots.mode})`);
  if (v?.memory) lines.push(`Memory: ${v.memory.freePct}% free, ${v.memory.level}`);
  if (v?.costToday !== undefined) lines.push(`AI today: $${v.costToday.toFixed(2)}`);
  return lines.join('\n');
}
