/**
 * Sample data for the shell until D2.6 wires it to the daemon. All names are made up.
 */
import type { AutonomyLevel } from '@strukt/shared/browser';

export type SpaceStatus = 'working' | 'needs' | 'review' | 'idle' | 'paused' | 'setup' | 'blocked' | 'done';

export interface Project {
  id: string;
  name: string;
  /** Where it lives, as the sidebar's second line: "harbor/apps/web", "harbor (whole repo)", "repo". */
  sub: string;
  /** The repo's name, when it differs from the project's or the project is one app of it. */
  repo?: string;
  /** The repo's initial: one icon per repo, so a monorepo's apps share it. */
  letter: string;
  /** A small badge on a favicon, when the engine chose one for an app of a monorepo. */
  badge?: string;
  color: string;
  /** The favicon, as a data URL, when the project has one. */
  iconUrl?: string;
  /** Where the favicon lives in the repo (loaded on demand). */
  iconPath?: string;
  appPath?: string;
  repoPath?: string;
  defaultBranch?: string;
  /** Where it pushes, once it has a remote. */
  remoteUrl?: string;
  commands?: Record<string, string>;
  filesToCopy?: string[];
}

/** A space's PR in a few words, as the engine last polled it (`prs.summaryOf`). */
export interface PrSummary {
  number: number;
  url: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  review: 'approved' | 'changes_requested' | 'review_required' | 'none';
  checks: 'pending' | 'passing' | 'failing' | 'none';
}

export interface Space {
  id: string;
  projectId: string;
  title: string;
  status: SpaceStatus;
  ticket?: string;
  branch: string;
  /** Main view: the editor or the AI conversation. */
  mode?: 'editor' | 'ai';
  /** The project's editor is off: the space shows in AI mode only (ADR 0035). */
  editorOff?: boolean;
  /** Priority (ADR 0038): first for a free work slot, last to be paused when memory is low. */
  priority?: boolean;
  /** Approval level (ADR 0058): what its agent runs without asking. */
  autonomy?: AutonomyLevel;
  /** One line on where the work stands, set by its agent or by you (D34.2). */
  statusLine?: string;
  /** What the engine knows about the space (absent in sample data). */
  engine?: {
    status: string;
    base: string;
    stackedOn: string | null;
    environmentId: string | null;
    worktreePath: string | null;
    portStart: number | null;
    setupStep: string | null;
    setupError: string | null;
    /** Files only you may change that the branch changes, waiting for your check. */
    sealedReview?: { sha: string; base: string; files: string[] } | null;
    createdAt: number;
    /** The PR Strukt opened for it ("#12"). */
    pr?: { key?: string; url?: string } | null;
    /** The open PR's checks as last polled: a failing check shows red on the step track. */
    ci?: 'pending' | 'passing' | 'failing' | 'none' | null;
    /** This iteration's PR as last polled: draft or not, the review decision, merged or closed. */
    prStatus?: PrSummary | null;
    workflowId?: string | null;
    phase?: string | null;
    iteration?: number;
  };
}

export const PROJECTS: Project[] = [
  {
    id: 'web',
    name: 'web',
    sub: 'harbor/apps/web',
    repo: 'harbor',
    appPath: 'apps/web',
    letter: 'W',
    color: '#3fb6a8',
  },
  {
    id: 'api',
    name: 'api',
    sub: 'harbor/apps/api',
    repo: 'harbor',
    appPath: 'apps/api',
    letter: 'A',
    color: '#3fb6a8',
  },
  {
    id: 'board',
    name: 'board',
    sub: 'harbor/apps/board',
    repo: 'harbor',
    appPath: 'apps/board',
    letter: 'B',
    color: '#3fb6a8',
  },
  { id: 'strukt', name: 'strukt', sub: 'repo', letter: 'S', color: '#c678dd' },
];

export const SPACES: Space[] = [
  {
    id: 'yearly',
    projectId: 'web',
    title: 'Yearly price shown as monthly',
    status: 'working',
    ticket: 'HBR-12',
    branch: 'hbr-12-yearly-price',
    statusLine: 'Tests for the toggle',
  },
  {
    id: 'limits',
    projectId: 'web',
    title: 'Plan limits on the pricing page',
    status: 'idle',
    ticket: 'HBR-11',
    branch: 'hbr-11-plan-limits',
  },
  {
    id: 'waitlist',
    projectId: 'api',
    title: 'Rate-limit the waitlist endpoint',
    status: 'needs',
    ticket: 'HBR-14',
    branch: 'hbr-14-rate-limit',
    statusLine: 'Asked where counters live',
  },
  {
    id: 'export',
    projectId: 'api',
    title: 'Waitlist export as CSV',
    status: 'blocked',
    ticket: 'HBR-32',
    branch: 'hbr-32-waitlist-csv',
  },
  {
    id: 'invite',
    projectId: 'api',
    title: 'Invite teammates by email',
    status: 'setup',
    ticket: 'HBR-27',
    branch: 'hbr-27-invite-email',
  },
  {
    id: 'touch',
    projectId: 'board',
    title: 'Touch drag between columns',
    status: 'review',
    branch: 'touch-drag',
  },
  {
    id: 'filters',
    projectId: 'board',
    title: 'Board filters persist in the URL',
    status: 'review',
    ticket: 'HBR-16',
    branch: 'hbr-16-board-filters',
  },
  {
    id: 'governor',
    projectId: 'strukt',
    title: 'Prototype the memory governor',
    status: 'paused',
    branch: 'memory-governor',
  },
  {
    id: 'skills',
    projectId: 'strukt',
    title: 'Document the skills page',
    status: 'working',
    branch: 'docs-skills-page',
  },
  {
    id: 'onboarding',
    projectId: 'web',
    title: 'Onboarding checklist',
    status: 'done',
    ticket: 'HBR-7',
    branch: 'hbr-7-onboarding',
  },
  {
    id: 'hero',
    projectId: 'web',
    title: 'Hero copy update',
    status: 'done',
    branch: 'hero-copy',
  },
];

/**
 * Queued in the sample: the two queued cards on Work's sample board. Spaces already started
 * (Plan limits, Waitlist export, Invite teammates, Document the skills page) are never here.
 */
export const SAMPLE_QUEUE = [
  { id: 'que_1', title: 'Rate-limit the login endpoint', projectId: 'api', position: 0 },
  { id: 'que_2', title: 'Changelog page for 0.9', projectId: 'strukt', position: 1 },
];

export const STATUS_LABEL: Record<SpaceStatus, string> = {
  working: 'Working',
  // One word for a space that waits on you, asked a question or not. Needs you is for the
  // cards themselves (Home's Needs you, the sidebar's count).
  needs: 'Needs you',
  review: 'In review',
  idle: 'Needs you',
  paused: 'Paused',
  setup: 'Setting up',
  blocked: 'Setup failed',
  done: 'Done',
};

/**
 * A space's status in a word, where the whole space is at hand: a blocked space that only waits
 * for your check of the sealed files its branch changes says so, not Setup failed.
 */
export function statusWordOf(space: Pick<Space, 'status' | 'engine'>): string {
  return space.status === 'blocked' && space.engine?.sealedReview
    ? 'Check the branch'
    : STATUS_LABEL[space.status];
}

export const STATUS_TONE: Record<SpaceStatus, 'green' | 'yellow' | 'blue' | 'muted' | 'cyan' | 'red'> = {
  working: 'green',
  needs: 'yellow',
  review: 'blue',
  idle: 'yellow',
  paused: 'muted',
  setup: 'cyan',
  blocked: 'red',
  done: 'muted',
};

/** The order spaces are listed in, most urgent first; "done" folds into its own row. */
export const STATUS_ORDER: SpaceStatus[] = [
  'blocked',
  'needs',
  'working',
  'setup',
  'review',
  'idle',
  'paused',
  'done',
];

/**
 * Groups for the sidebar's "by state" view (setting up counts as working, a failed setup as your
 * turn). Needs you holds every space that waits on you, asking a question or not.
 */
export const STATE_GROUPS: { status: SpaceStatus; label: string; also?: SpaceStatus[] }[] = [
  { status: 'needs', label: 'Needs you', also: ['idle'] },
  { status: 'working', label: 'Working' },
  { status: 'review', label: 'In review' },
  { status: 'paused', label: 'Paused' },
];

/** Whether a space in this state belongs to the group. */
export const inStateGroup = (g: (typeof STATE_GROUPS)[number], state: SpaceStatus): boolean =>
  g.status === state || Boolean(g.also?.includes(state));

export const stateOf = (s: Pick<Space, 'status'>): SpaceStatus =>
  s.status === 'setup' ? 'working' : s.status === 'blocked' ? 'needs' : s.status;

export const byStatus = <T extends Pick<Space, 'status'>>(list: T[]): T[] =>
  [...list].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
