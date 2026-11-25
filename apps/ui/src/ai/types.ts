/** The shapes the AI procedures return, as the renderer sees them (JSON over the bridge). */

export type EntryKind =
  'user' | 'assistant' | 'reasoning' | 'tool_use' | 'tool_result' | 'ask' | 'compact' | 'system' | 'error';

/** What an edit step changes (`data.diff` on a `tool_use` entry). */
export interface StepDiff {
  file: string;
  hunks: { old: string; new: string }[];
  added: number;
  removed: number;
}

export interface Entry {
  seq: number;
  chapterId: string;
  turnId: string | null;
  kind: EntryKind;
  text: string;
  data: Record<string, unknown>;
  at: number;
}

export interface ChapterInfo {
  id: string;
  seq: number;
  title: string;
  status: 'open' | 'closed';
  turns: number;
  costUsd: number;
  contextUsed: number;
  contextWindow: number;
  handover: string | null;
  summary: string | null;
  startedAt: number;
  endedAt: number | null;
  canAsk: boolean;
}

import type { TurnHold } from '../travel/useTravel';

export interface Waiting {
  id: string;
  text: string;
  at: number;
}

export interface Live {
  status: 'idle' | 'working' | 'background';
  turnId: string | null;
  startedAt: number | null;
  partial: string;
  activity: string | null;
  steps: number;
  waiting: Waiting[];
  /** Turns wait for the connection or a usage limit (D16). */
  hold?: TurnHold | null;
  provider: string;
  model: string;
  effort: string | null;
  context: { used: number; window: number; percent: number };
  suggestNewChapter: boolean;
  compactPending: boolean;
  sessionOpen: boolean;
  /** You took the session over in a terminal; missing from older engines. */
  takenOver?: boolean;
  /** The next message the agent suggests (D22.4); missing from older engines. */
  suggestion?: string | null;
  capabilities: {
    sendNow: boolean;
    compact: boolean;
    fork: boolean;
    effort: boolean;
    takeOver?: boolean;
    /** Editing an earlier message continues from it (D22.1). */
    rollback?: boolean;
  };
}

/** A question in an Ask tab, with its answer. */
export interface AskData {
  id: string;
  question: string;
  answer: string;
  status: 'running' | 'done' | 'error';
  error: string | null;
  askedAt: number;
  answeredAt: number | null;
}

/** An Ask tab: a read-only fork of the session. */
export interface AskTabData {
  id: string;
  spaceId: string;
  title: string;
  createdAt: number;
  asks: AskData[];
  busy: boolean;
}

/** A slash command the composer offers. */
export interface SlashCommandInfo {
  name: string;
  description: string;
  source: 'repo' | 'user' | 'strukt' | 'provider';
  hint?: string;
}

/** An Inbox card (question, approval…) as the timeline shows it. */
/** What you answered on a card. `always`: allowed for good in this project. */
export interface CardAnswer {
  choice?: number;
  text?: string;
  allow?: boolean;
  always?: boolean;
}

export interface InboxCardData {
  id: string;
  kind: string;
  spaceId: string | null;
  title: string;
  body: string;
  options: { label: string; description?: string }[];
  recommended: number | null;
  detail: string | null;
  /** For approvals: what Always allow would allow for good in this project. Missing from older engines. */
  alwaysAllow?: string | null;
  blocking: boolean;
  ref: string | null;
  state: 'open' | 'answered' | 'dismissed';
  answer: CardAnswer | null;
  autoDecided: boolean;
  createdAt: number;
}

export interface Timeline {
  chapter: ChapterInfo | null;
  chapters: ChapterInfo[];
  entries: Entry[];
  /** The space's Inbox cards; missing from older engines. */
  cards?: InboxCardData[];
  lastSeq: number;
  live: Live;
}

export interface ModelOption {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort?: string;
  contextWindow: number;
  default?: boolean;
}

export interface FileChange {
  path: string;
  added: number | null;
  deleted: number | null;
  status: 'added' | 'modified' | 'deleted' | 'untracked';
  byAi: boolean;
}

export interface Changes {
  available: boolean;
  all: FileChange[];
  thisTurn: FileChange[];
  turnId: string | null;
}
