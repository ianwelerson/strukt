/** What the engine's codeReview procedures return, as the window sees it (JSON). */

export type Verdict = 'approve' | 'request_changes' | 'comment';
export type Tone = 'ok' | 'warn' | 'bad' | 'none';
export type CheckoutState = 'none' | 'preparing' | 'ready' | 'failed';

export interface ReviewSummary {
  id: string;
  provider: string;
  hostName: string;
  repo: string;
  number: number;
  url: string;
  title: string;
  author: string;
  isDraft: boolean;
  state: 'open' | 'closed' | 'merged';
  head: string;
  base: string;
  headSha: string;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  checks: string;
  projectId: string | null;
  source: 'requested' | 'link';
  requested: boolean;
  hidden: boolean;
  updatedAt: number | null;
  verdict: { label: string; tone: Tone; from: 'posted' | 'full' | 'pre' | null };
  reviewing: boolean;
  checkoutState: CheckoutState;
}

export interface Finding {
  id: string;
  title: string;
  file?: string;
  line?: number;
  severity: 'high' | 'med' | 'low';
  detail: string;
  state: 'open' | 'dismissed' | 'fixed';
}

export interface Report {
  id: string;
  kind: 'full' | 'pre';
  sha: string;
  status: 'running' | 'done' | 'error';
  verdict: Verdict | null;
  headline: string;
  summary: string;
  holds: string[];
  findings: Finding[];
  nits: string[];
  verified: string[];
  provider: string | null;
  model: string | null;
  error: string | null;
  startedAt: number;
  endedAt: number | null;
  label: string;
  tone: Tone;
}

export interface DraftComment {
  id: string;
  path: string;
  line: number;
  side: 'old' | 'new';
  body: string;
  findingId?: string;
  include: boolean;
}

export interface Draft {
  event: Verdict;
  body: string;
  comments: DraftComment[];
  reportId?: string;
  edited?: boolean;
  editedAt: number;
}

export interface ReviewDetail extends ReviewSummary {
  checkout: {
    state: CheckoutState;
    path: string | null;
    bytes: number | null;
    sha: string | null;
    stale: boolean;
    error: string | null;
  };
  report: Report | null;
  preReview: Report | null;
  draft: Draft | null;
  posted: { event: Verdict; at: number; url: string; sha: string; comments: number } | null;
  allowTests: boolean;
  testsAllowed: boolean;
  can: { post: boolean; images: boolean; threads: boolean };
}

export interface HostSync {
  provider: string;
  displayName: string;
  syncedAt: number | null;
  error: string | null;
  count: number;
  on: boolean;
}

export interface ReviewList {
  items: ReviewSummary[];
  hiddenCount: number;
  hosts: HostSync[];
}

export interface ReviewFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  added: number | null;
  deleted: number | null;
  viewed: boolean;
}

export interface ThreadComment {
  id: string;
  author: string;
  bot: boolean;
  body: string;
  createdAt: number;
}

export interface Thread {
  id: string;
  path: string;
  line: number | null;
  side: 'old' | 'new';
  comments: ThreadComment[];
}

export interface Quote {
  path: string;
  from: number;
  to: number;
  text: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  quote: Quote | null;
  at: number;
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  approve: 'Approve',
  request_changes: 'Request changes',
  comment: 'Comment',
};
