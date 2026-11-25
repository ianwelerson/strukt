/** What the engine sends for a space's workflow, checks, review and PR (D10). */

export type RequirementStatus = 'passed' | 'skipped' | 'failed' | 'running' | 'pending' | 'waiting';
export type PhaseStatus = 'done' | 'current' | 'hold' | 'todo' | 'skipped';

export type RequirementId =
  | 'review'
  | 'local_checks'
  | 'one_commit'
  | 'explanation'
  | 'wrap_up_note'
  | 'preview'
  | 'visual_match'
  | 'pr_evidence';

export interface RequirementResult {
  requirement: RequirementId;
  label: string;
  status: RequirementStatus;
  reason: string;
  action?: 'approve' | 'run' | 'confirm';
}

export interface PhaseView {
  id: string;
  name: string;
  kind: string;
  status: PhaseStatus;
  requirements: RequirementResult[];
}

export interface WorkflowState {
  spaceId: string;
  workflow: { id: string; name: string; builtIn: boolean };
  phases: PhaseView[];
  current: number;
  finished: boolean;
  waiting: boolean;
  next: string;
  actions: ('approve_plan' | 'finish_phase')[];
  git: {
    sha: string;
    base: string;
    baseRef: string;
    ahead: number;
    behind: number;
    dirty: number;
    inBase: number;
    forcePushed: boolean;
  } | null;
}

export interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  phases: { name: string }[];
}

export interface CheckRun {
  id: string;
  sha: string;
  status: 'queued' | 'running' | 'passed' | 'failed' | 'stopped' | 'timed_out' | 'error';
  flaky: boolean;
  commands: { command: string; status: string; tail: string; reason?: string }[];
  rewrote: string[];
  error: string | null;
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

export interface Review {
  id: string;
  sha: string;
  kind: 'full' | 'focused';
  status: 'running' | 'done' | 'error';
  reason: string;
  findings: Finding[];
  summary: string;
  error: string | null;
}

export interface PrIssue {
  kind: 'checks' | 'conflicts' | 'behind' | 'changes_requested' | 'comments' | 'budget';
  blocking: boolean;
  text: string;
}

/** One PR of a space, newest first in its list. */
export interface PrHistoryItem {
  number: number;
  url: string;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  base: string;
  head: string;
  /** The space's iteration it was opened in. */
  iteration: number;
  openedAt: number;
  updatedAt: number;
}

export interface PrView {
  pr: {
    number: number;
    url: string;
    title: string;
    state: 'open' | 'closed' | 'merged';
    draft: boolean;
    base: string;
    head: string;
    checks: {
      state: 'pending' | 'passing' | 'failing' | 'none';
      items: { name: string; state: 'pending' | 'passing' | 'failing' }[];
    };
    review: string;
    reviewers: { login: string; state: string }[];
    mergeable: boolean | null;
    behindBy: number;
    error: string | null;
  } | null;
  comments: { id: string; author: string; body: string; path?: string; line?: number }[];
  issues: PrIssue[];
  next: string;
  actions: ('open' | 'update_branch' | 'rerequest_review' | 'mark_ready' | 'retarget')[];
  retarget: { from: string; to: string } | null;
  /** This space's actions waiting in the Outbox (D16.3). */
  outbox?: { id: string; kind: string; title: string; state: string }[];
  /** The project has no checks command: you push and open the PR yourself. */
  noChecks?: boolean;
}

export interface PrDraft {
  title: string;
  body: string;
  base: string;
  head: string;
  commits: number;
  checks: string;
  checksPassed: boolean;
  /** The project has no checks command. */
  noChecks?: boolean;
  host: { id: string; name: string } | null;
  ticket: string | null;
  source: 'ai' | 'local';
}

/** What the engine sends for a space's preview check, visual match and evidence (D14). */
export interface VerifyShot {
  index: number;
  role: 'after' | 'before' | 'design';
  page: string;
  size: string;
  width: number;
  height: number;
  diffPercent: number | null;
  uploaded: boolean;
}

export interface VerifyRun {
  id: string;
  kind: 'preview' | 'visual' | 'evidence';
  sha: string;
  status: 'waiting' | 'running' | 'passed' | 'failed' | 'error' | 'stopped';
  reason: string;
  previewUrl: string | null;
  previewSha: string | null;
  startedAt: number;
  endedAt: number | null;
  shots: VerifyShot[];
  gif: boolean;
  video: boolean;
  faked: { method: string; url: string; rule: string }[];
}

export interface VerificationView {
  spaceId: string;
  sha: string | null;
  ui: boolean | null;
  files: number;
  source: { template: string | null; host: string | null } | null;
  sizes: string[];
  tolerance: number;
  references: { id: string; name: string; kind: string; role: string }[];
  preview: VerifyRun | null;
  visual: VerifyRun | null;
  evidence: VerifyRun | null;
  browser: { installed: boolean; video: boolean; version: string };
  running: boolean;
}
