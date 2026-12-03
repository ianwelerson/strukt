/**
 * Code hosts: where repos and pull requests live (GitHub first, GitLab as an experimental
 * integration, Bitbucket later).
 * D9 needs repo info, PR status and review requests; creating and updating draft PRs, their
 * comments, reruns and re-requesting review join in D10; reading PR links, fetching a PR's
 * head, posting reviews and uploading images in D11.
 */

import type { PreviewSeen } from '@strukt/shared';

/** owner/name on one host. */
export interface RepoRef {
  /** The provider's id ('github'). */
  host: string;
  owner: string;
  name: string;
}

export interface RepoInfo extends RepoRef {
  defaultBranch: string;
  private: boolean;
  url: string;
  /** The URL to clone from, when there is no local clone to check a PR out from. */
  cloneUrl?: string;
}

export type CheckState = 'pending' | 'passing' | 'failing' | 'none';
export type ReviewState = 'approved' | 'changes_requested' | 'review_required' | 'none';

export interface PrCheck {
  name: string;
  state: Exclude<CheckState, 'none'>;
  url?: string;
  /** The host's id for it, to rerun it. */
  id?: string;
  /**
   * Why a failing check failed, when the host can tell: `infra` (it never really ran: a runner
   * that didn't start, a cancelled job) or `budget` (the account's CI minutes or spending limit
   * ran out). Anything else is a real failure.
   */
  failure?: 'infra' | 'budget';
}

/** A comment on a PR: in the conversation, or on a line. */
export interface PrComment {
  id: string;
  author: string;
  /** Bots don't count as people asking for changes. */
  bot: boolean;
  body: string;
  path?: string;
  line?: number;
  /** Which side of the diff a line comment is on: the old file or the new one. */
  side?: 'old' | 'new';
  /** The comment this one answers, in a line thread. */
  replyTo?: string;
  createdAt: Date;
}

export interface NewPr {
  head: string;
  base: string;
  title: string;
  /** Markdown. */
  body: string;
}

export interface PrStatus {
  number: number;
  url: string;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  head: string;
  base: string;
  checks: { state: CheckState; items: PrCheck[] };
  review: ReviewState;
  /** null while the host is still working it out. */
  mergeable: boolean | null;
  /** Commits on the base that the branch doesn't have. */
  behindBy?: number;
  /** The commit at the head of the PR. */
  headSha?: string;
  body?: string;
  /** Each reviewer's latest verdict. */
  reviewers?: { login: string; state: ReviewState }[];
  /** Who opened it. */
  author?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
}

/** A PR someone asked you to review. */
export interface ReviewRequest {
  repo: RepoRef;
  number: number;
  url: string;
  title: string;
  author: string;
  draft: boolean;
  additions?: number;
  deletions?: number;
  /** Branches, when the host lists them with the request. */
  head?: string;
  base?: string;
  updatedAt: Date;
}

/** Your verdict on someone's PR. Only ever posted after you confirm it. */
export type ReviewEvent = 'approve' | 'request_changes' | 'comment';

/** A comment on one line of a PR, posted with a review. */
export interface ReviewLineComment {
  path: string;
  line: number;
  side: 'old' | 'new';
  /** Markdown. */
  body: string;
}

export interface NewReview {
  event: ReviewEvent;
  /** Markdown; may be empty for an approval. */
  body: string;
  /** The PR head the review is about; the host refuses it when the PR moved on. */
  commitSha: string;
  comments: ReviewLineComment[];
}

/** An image to show inline in a comment (`uploadImage`). */
export interface ImageUpload {
  name: string;
  contentType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  bytes: Uint8Array;
}

/** A repo you can reach on the host, for Add a project. */
export interface HostRepo extends RepoRef {
  description: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  url: string;
  defaultBranch: string;
  /** When it last changed, ms since the epoch; null when the host doesn't say. */
  updatedAt: number | null;
}

/** A repo to create on the host: always empty, so Strukt pushes the first commit. */
export interface NewHostRepo {
  /** You or one of your organizations. */
  owner: string;
  name: string;
  private: boolean;
  description?: string;
}

/**
 * One setting of a repo on the host, as the AI proposes it and you apply it, one at a time.
 * Every change is one you can undo in the host's own settings.
 */
export type RepoChange =
  | { kind: 'description'; description: string; topics: string[] }
  | { kind: 'protectBranch'; branch: string; approvals: number }
  | { kind: 'mergeOptions'; squash: boolean; merge: boolean; rebase: boolean; deleteBranchOnMerge: boolean }
  | { kind: 'labels'; labels: { name: string; color: string; description?: string }[] }
  | { kind: 'visibility'; private: boolean }
  | { kind: 'collaborator'; login: string; permission: 'pull' | 'push' | 'admin' };

export const CODE_HOST_CAPABILITIES = [
  'repos',
  'createRepo',
  'repoSettings',
  'prStatus',
  'reviewRequests',
  'createPr',
  'comments',
  'rerunChecks',
  'requestReview',
  'markReady',
  'postReview',
  'previews',
  'uploadImage',
] as const;
export type CodeHostCapability = (typeof CODE_HOST_CAPABILITIES)[number];

/** What a code host can't do without each capability, for an experimental card (ADR 0034). */
const CODE_HOST_GAP_TEXT: Record<CodeHostCapability, string> = {
  repos: 'Doesn’t list your repos in Add a project',
  createRepo: 'Doesn’t create repos',
  repoSettings: 'Doesn’t change repo settings',
  prStatus: 'Doesn’t read PR status',
  reviewRequests: 'Doesn’t list PRs waiting for your review',
  createPr: 'Doesn’t open draft PRs',
  comments: 'Doesn’t read PR comments',
  rerunChecks: 'Doesn’t rerun checks',
  requestReview: 'Doesn’t ask people to review',
  markReady: 'Doesn’t mark PRs ready',
  postReview: 'Doesn’t post reviews',
  previews: 'Doesn’t find preview deployments',
  uploadImage: 'Doesn’t upload images to comments',
};

/** What a code host can't do yet, from the capabilities it leaves off, in the list's order. */
export function codeHostGaps(capabilities: Iterable<CodeHostCapability>): string[] {
  const has = new Set(capabilities);
  return CODE_HOST_CAPABILITIES.filter((c) => !has.has(c)).map((c) => CODE_HOST_GAP_TEXT[c]);
}

export interface CodeHostProvider {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: ReadonlySet<CodeHostCapability>;
  /** Who it is signed in as. Fails when it can't sign in. */
  whoami(): Promise<{ name: string }>;
  /** owner/name when a git remote URL points at this host, null otherwise. Works offline. */
  parseRemote(remoteUrl: string): RepoRef | null;
  repoInfo(repo: RepoRef): Promise<RepoInfo>;
  /** The open (or most recent) PR for a branch, or null when there is none. */
  prForBranch(repo: RepoRef, branch: string): Promise<PrStatus | null>;
  prStatus(repo: RepoRef, number: number): Promise<PrStatus>;
  listReviewRequests(): Promise<ReviewRequest[]>;
  /** Opens a PR as a draft. Strukt never opens one ready for review. (`createPr`) */
  createDraftPr?(repo: RepoRef, pr: NewPr): Promise<PrStatus>;
  /** Changes a PR's title, description or base. (`createPr`) */
  updatePr?(
    repo: RepoRef,
    number: number,
    patch: Partial<Pick<NewPr, 'title' | 'body' | 'base'>>,
  ): Promise<PrStatus>;
  /** Comments on the PR and on its lines, oldest first. (`comments`) */
  listPrComments?(repo: RepoRef, number: number): Promise<PrComment[]>;
  /** Runs these checks again. (`rerunChecks`) */
  rerunChecks?(repo: RepoRef, checks: readonly PrCheck[]): Promise<void>;
  /** Asks these people to review again. (`requestReview`) */
  requestReview?(repo: RepoRef, number: number, reviewers: readonly string[]): Promise<void>;
  /** Marks a draft ready for review. Only ever called when you click Mark ready. (`markReady`) */
  markReady?(repo: RepoRef, number: number): Promise<void>;
  /**
   * The newest preview deployment for a branch, with the commit it was built from, or null
   * when the host has none. (`previews`)
   */
  previewFor?(
    repo: RepoRef,
    ref: { branch: string; sha: string; pr?: number | null },
  ): Promise<PreviewSeen | null>;
  /** The repo and number a PR link points at on this host, or null. Works offline. */
  parsePrUrl?(url: string): { repo: RepoRef; number: number } | null;
  /**
   * The ref to fetch a PR's head from the repo's remote (`refs/pull/12/head`), so a PR from a
   * fork can be checked out too. Without it the head branch is fetched by name.
   */
  prHeadRef?(number: number): string;
  /**
   * Posts your review: approve, request changes or comment, with line comments. Only ever
   * called after you confirm it; Strukt never approves by itself. (`postReview`)
   */
  postReview?(repo: RepoRef, number: number, review: NewReview): Promise<{ id: string; url: string }>;
  /** Uploads an image and returns a URL that shows inline in comments. (`uploadImage`) */
  uploadImage?(repo: RepoRef, image: ImageUpload): Promise<{ url: string }>;
  /** Every repo you can reach: yours, your organizations' and ones shared with you. (`repos`) */
  listRepos?(): Promise<HostRepo[]>;
  /** The https address a repo is cloned from. Works offline. (`repos`) */
  cloneUrl?(repo: RepoRef): string | Promise<string>;
  /**
   * The https sign-in for this host's repos, or null when there is none. Handed to the clone
   * or push through its environment, never written down. (`repos`)
   */
  gitAuth?(): Promise<{ username: string; password: string } | null>;
  /** You and the organizations you can create repos in. (`createRepo`) */
  repoOwners?(): Promise<{ login: string; kind: 'user' | 'org' }[]>;
  /** Creates an empty repo. Only after you confirm. (`createRepo`) */
  createRepo?(repo: NewHostRepo): Promise<RepoInfo>;
  /** Makes one change to a repo's settings. Only after you confirm it. (`repoSettings`) */
  applyRepoChange?(repo: RepoRef, change: RepoChange): Promise<void>;
}

/** Splits a git remote (https, ssh or scp form) into host and path. */
export function splitRemote(remoteUrl: string): { host: string; path: string } | null {
  const m = remoteUrl.trim().match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i);
  if (!m) return null;
  return { host: m[1]!.toLowerCase(), path: m[2]! };
}
