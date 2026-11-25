import type { AutonomyLevel } from '@strukt/shared/browser';
/** Home's data as the engine sends it (home.timeline, home.overview, home.memory). */

export type HomeMessageKind =
  'user' | 'assistant' | 'tool' | 'system' | 'action' | 'brief' | 'digest' | 'error';

export interface HomeMessage {
  seq: number;
  chapterId: string;
  kind: HomeMessageKind;
  text: string;
  data: Record<string, unknown>;
  at: number;
}

export interface FoundSpace {
  spaceId: string;
  title: string;
  branch: string;
  reason: string;
  files: string[];
}

/** What Home worked out before showing a Ready to create card. */
export interface Found {
  request?: string;
  description?: string;
  project?: { id: string; name: string; label: string; appPath: string };
  alternatives?: { id: string; label: string }[];
  ticket?: { key: string; title: string; provider: string } | null;
  ticketNote?: string;
  related?: FoundSpace[];
  stackedOn?: { spaceId: string; branch: string; title: string } | null;
  skills?: string[];
  workflow?: string | null;
  /** The level the space starts with (ADR 0058): the project's default. */
  autonomy?: AutonomyLevel;
  memoryFree?: number | null;
  memoryLevel?: string | null;
  /** What a card shows before it runs: a dashboard plan or a widget diff (D18.7). */
  preview?: unknown;
}

export interface HomeAction {
  id: string;
  chapterId: string | null;
  kind: 'call' | 'create_space' | 'add_server' | 'server_secret' | 'choose' | 'setup' | 'approval';
  path: string | null;
  title: string;
  input: Record<string, unknown>;
  found: Found | null;
  status: 'pending' | 'running' | 'done' | 'declined' | 'failed';
  result: unknown;
  error: string | null;
  createdAt: number;
  decidedAt: number | null;
}

export interface HomeChapter {
  id: string;
  seq: number;
  title: string;
  status: 'open' | 'closed';
  turns: number;
  day: string;
  startedAt: number;
  endedAt: number | null;
  handover?: string | null;
}

export interface HomeSpaceRef {
  id: string;
  title: string;
  status: string;
  phase: string | null;
  projectId: string;
  branch: string;
}

export interface HomeTimeline {
  on: boolean;
  chapter: HomeChapter | null;
  chapters: HomeChapter[];
  messages: HomeMessage[];
  actions: HomeAction[];
  spaces: HomeSpaceRef[];
  running: boolean;
  streaming: string;
  context: { used: number; window: number; percent: number };
  suggestChapter: boolean;
}

export interface HomeMemory {
  id: string;
  group: 'you' | 'projects' | 'rules';
  text: string;
  projectId: string | null;
  source: 'you' | 'home';
  createdAt: number;
  updatedAt: number;
}

export interface NeedsYou {
  inbox: {
    cardId: string;
    kind: string;
    title: string;
    spaceId: string | null;
    space: string | null;
    /** A card about a project: `workflow_removed` when a pull removed one of its workflows. */
    about?: string;
    projectId?: string;
  }[];
  reviews: { codeReviewId: string; repo: string; number: number; title: string; author: string | null }[];
  work: { cardId: string; provider: string | null; key: string | null; title: string; why: string }[];
  home: { actionId: string; title: string }[];
}

export interface HomeOverview {
  needsYou: NeedsYou;
  spaces: {
    id: string;
    title: string;
    status: string;
    projectId: string;
    branch: string;
    phase: string | null;
  }[];
  queuedItems: { id: string; title: string; projectId: string; status: string; position: number }[];
  vitals: {
    memory?: { freePct: number; level: string };
    slots?: { used: number; capacity: number; mode: string };
  } | null;
  /** Today's morning brief, once it is written (an older engine leaves it out). */
  brief?: { text: string; at: number } | null;
  /** Each open space's day so far (an older engine leaves it out). */
  today?: SpacesToday;
}

/** What a stretch of a space's day shows: working, waiting on you, in review, paused for memory. */
export type DayKind = 'run' | 'ask' | 'rev' | 'pause';

export interface SpacesToday {
  from: number;
  to: number;
  spaces: { spaceId: string; stretches: { kind: DayKind; from: number; to: number }[] }[];
}
