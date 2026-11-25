/**
 * Pull requests (D10.4, D10.5): draft PRs through the code host provider, the CI wait, the
 * one-commit, explanation and wrap-up note requirements, and watching an open PR.
 *
 * Strukt only ever opens drafts. Marking a PR ready, approving and merging are yours: the engine
 * never calls them. Opening a PR and posting a comment are external actions, so each waits for
 * your confirmation (a card, or the Open a draft PR dialog).
 *
 * A project with no checks command (ADR 0007, 9 November 2026): Strukt never pushes its spaces
 * or opens their PRs on its own. You do, from the space. Agents and automatic steps are refused
 * and a Ready to push card tells you instead.
 */
import { trackedSmall } from '../activity/small';
import {
  desc,
  eq,
  pullRequests,
  spaces as spacesTable,
  workItems,
  type Database,
  type Json,
  type PullRequestRow,
  type Space,
} from '@strukt/db';
import {
  baseRef,
  branchExists,
  branchState,
  commitMessages,
  git,
  GitError,
  gitOk,
  hardenedGit,
  remoteBranchExists,
  type BranchState,
} from '@strukt/git';
import {
  offlineError,
  type CallRecorder,
  type CodeHostProvider,
  type PrCheck,
  type PrComment,
  type PrStatus,
  type ProviderRegistry,
  type RepoRef,
  type TrackerProvider,
} from '@strukt/providers';
import { DEFAULT_PR_DESCRIPTION_PROMPT, newId, promptOrDefault, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { EnvironmentsService } from '../environments';
import type { ProjectsService } from '../projects';
import type { Settings, SettingsService } from '../settings';
import type { SpacesService } from '../spaces';
import type { PushesService, PushResult } from '../spaces/push';
import type { HoldInput, OutboxItem, OutboxService } from '../travel/outbox';
import { struktCommandText } from '../ai/commands';
import { commandsOf, type ChecksService } from './checks';
import {
  checksFailure,
  checksFailureText,
  NO_CHECKS_NOTE,
  NO_CHECKS_REFUSAL,
  noChecksError,
  type ActionBy,
} from './checkText';
import {
  approvalHolds,
  requirementPasses,
  type RequirementResult,
  type WorkflowContext,
  type WorkflowsService,
} from './engine';

// Inputs ---------------------------------------------------------------------------------------

const SpaceId = z.string().min(1);
/** A branch name as git and the code host take it: no spaces, no leading dash. */
export const BranchName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^(?!-)[A-Za-z0-9._/-]+$/, 'Give a branch name, like main.');
export const PrSpaceInput = z.object({ spaceId: SpaceId }).strict();
export const OpenPrInput = z
  .object({
    spaceId: SpaceId,
    title: z.string().trim().min(1).max(256),
    body: z.string().max(60_000),
    /** Run the local checks first when they haven't passed on this commit; the push waits. */
    runChecks: z.boolean().default(true),
    /** The branch to merge into. Default: the space's base. */
    base: BranchName.optional(),
  })
  .strict();
export const UpdatePrInput = z
  .object({
    spaceId: SpaceId,
    title: z.string().trim().min(1).max(256).optional(),
    body: z.string().max(60_000).optional(),
  })
  .strict();
export const SquashInput = z
  .object({ spaceId: SpaceId, message: z.string().trim().min(1).max(10_000).optional() })
  .strict();

// Shapes ---------------------------------------------------------------------------------------

export interface PrDraft {
  title: string;
  body: string;
  base: string;
  head: string;
  /** The branch's own commits. */
  commits: number;
  /** The project's checks, as the dialog shows them. */
  checks: string;
  /** The checks already passed on this commit. */
  checksPassed: boolean;
  /** The project has no checks command: the push goes as it is, and only you open the PR. */
  noChecks: boolean;
  /** Who it would be opened as, and where. */
  host: { id: string; name: string } | null;
  ticket: string | null;
  source: 'ai' | 'local';
}

/** Something on an open PR you may need to know about. */
export interface PrIssue {
  kind: 'checks' | 'conflicts' | 'behind' | 'changes_requested' | 'comments' | 'budget';
  /** Blocks the merge (the default watch setting shows only these). */
  blocking: boolean;
  text: string;
}

/** What Strukt keeps about a PR besides its columns (pull_requests.data). */
interface PrData {
  checks?: PrStatus['checks'];
  review?: PrStatus['review'];
  reviewers?: { login: string; state: PrStatus['review'] }[];
  mergeable?: boolean | null;
  behindBy?: number;
  polledAt?: number;
  /** When the current head's CI wait started. */
  ciSince?: number;
  ciSha?: string;
  /** Infra failures already rerun, per head commit. */
  reruns?: Record<string, boolean>;
  /** The last budget notice and the last budget retry. */
  budgetNoticeAt?: number;
  budgetRetryAt?: number;
  /** Comments already seen (by id), and the unseen human ones. */
  seen?: string[];
  newComments?: { author: string; body: string; path?: string; line?: number }[];
  wrapUpAt?: number;
  error?: string;
  /**
   * CI checks seen on the current head, by name: the run id their Activity events share and
   * whether it ended. `ciRunsSha` is the head they belong to; a new head starts over.
   */
  ciRuns?: Record<string, { id: string; done: boolean }>;
  ciRunsSha?: string;
}

/** One PR of a space, for its list of PRs. */
export interface PrHistoryItem {
  number: number;
  url: string;
  title: string;
  state: PullRequestRow['state'];
  draft: boolean;
  base: string;
  head: string;
  /** The space's iteration it was opened in. */
  iteration: number;
  openedAt: number;
  updatedAt: number;
}

/**
 * A space's PR in a few words, for the shell's state words (the sidebar row, the bar's pill,
 * Home and Work): open or ended, draft or not, the review decision and the checks.
 */
export interface PrSummary {
  number: number;
  url: string;
  state: PullRequestRow['state'];
  draft: boolean;
  review: PrStatus['review'];
  checks: PrStatus['checks']['state'];
}

export interface PrView {
  pr: {
    number: number;
    url: string;
    title: string;
    body: string;
    state: PullRequestRow['state'];
    draft: boolean;
    base: string;
    head: string;
    headSha: string;
    checks: PrStatus['checks'];
    review: PrStatus['review'];
    reviewers: { login: string; state: PrStatus['review'] }[];
    mergeable: boolean | null;
    behindBy: number;
    polledAt: number | null;
    error: string | null;
  } | null;
  comments: PrComment[];
  issues: PrIssue[];
  /** The Next box for the PR. */
  next: string;
  /** What you can do now. */
  actions: ('open' | 'update_branch' | 'rerequest_review' | 'mark_ready' | 'retarget')[];
  /** Where this space's stacked base went. */
  retarget: { from: string; to: string } | null;
  /** This space's actions waiting in the Outbox for your Send (D16.3). */
  outbox: OutboxItem[];
  /** The project has no checks command: you push and open the PR yourself. */
  noChecks: boolean;
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const BUDGET_RETRY_MS = 30 * 60_000;
const POLL_MS = 30_000;
const MAX_FIXES = 2;

/** True when the body has a summary paragraph and a How to test section with steps. */
/**
 * The PR description's instructions: your prompt from Settings › Pull requests (or the
 * built-in one), your additions for pull requests, then the two sections Strukt checks for.
 */
export function prDescriptionSystem(s: Pick<Settings, 'prs.descriptionPrompt' | 'prompts.pr'>): string {
  const extra = s['prompts.pr'].trim();
  return [
    promptOrDefault(s['prs.descriptionPrompt'], DEFAULT_PR_DESCRIPTION_PROMPT),
    ...(extra ? [`Also, from the user:\n${extra}`] : []),
    'Write exactly two sections, "## What changed" and "## How to test", and nothing else.',
  ].join('\n\n');
}

export function hasExplanation(body: string): boolean {
  const text = body.replace(/\r/g, '');
  const how = /^#{1,6}\s*how to test\s*$/im.exec(text);
  if (!how) return false;
  const after = text
    .slice(how.index + how[0].length)
    .split(/^#{1,6}\s/m)[0]!
    .trim();
  const before = text
    .slice(0, how.index)
    .replace(/^#{1,6}.*$/gm, '')
    .trim();
  return before.length >= 10 && after.length >= 5;
}

/** Replaces (or adds) a `## <title>` section of a PR body, keeping the rest (evidence, D14). */
export function replaceSection(body: string, title: string, content: string): string {
  const re = new RegExp(`(^|\\n)## ${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n[\\s\\S]*?(?=\\n## |$)`);
  const section = `## ${title}\n${content.trim()}\n`;
  if (re.test(body)) return body.replace(re, (_m, lead: string) => `${lead}${section}`).trimEnd() + '\n';
  return `${body.trimEnd()}\n\n${section}`;
}

export interface PrsDeps {
  database: Database;
  spaces: SpacesService;
  projects: ProjectsService;
  environments: EnvironmentsService;
  settings: SettingsService;
  providers: ProviderRegistry;
  workflows: WorkflowsService;
  checks: ChecksService;
  pushes: PushesService;
  send: (spaceId: string, text: string) => Promise<unknown>;
  conversing: (spaceId: string) => boolean;
  isBusy: (spaceId: string) => boolean;
  /** What Decide for me answered in a space (the questions and the answers), for the wrap-up. */
  decisions?: (spaceId: string) => string[];
  /** Waits between retries of a failed host call (tests pass 0). */
  retryDelayMs?: number;
  /**
   * Travel mode (D16): offline, external actions wait in the Outbox; offline or low-bandwidth,
   * the CI wait doesn't poll.
   */
  travel?: { offline(): boolean; lowBandwidth(): boolean };
  outbox?: OutboxService;
  /** Records the small model's calls (the PR description) for Activity's usage. */
  calls?: CallRecorder;
  now?: () => number;
  onError?: (error: unknown, context: string) => void;
}

export function createPrs(deps: PrsDeps) {
  const { database, spaces, workflows, settings } = deps;
  const { db, events } = database;
  const onError = deps.onError ?? (() => {});
  const now = deps.now ?? Date.now;
  const retryDelay = deps.retryDelayMs ?? 2000;

  // Records ------------------------------------------------------------------------------------

  function prOf(spaceId: string): PullRequestRow | undefined {
    return db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.spaceId, spaceId))
      .orderBy(desc(pullRequests.createdAt))
      .limit(1)
      .get();
  }
  const openPr = (spaceId: string) => {
    const pr = prOf(spaceId);
    return pr?.state === 'open' ? pr : undefined;
  };
  const dataOf = (pr: PullRequestRow) => pr.data as unknown as PrData;
  /** The iteration a PR was opened in. PRs from before iterations were kept belong to the first. */
  const roundOf = (pr: PullRequestRow) => {
    const r = (pr.data as Record<string, Json>).iteration;
    return typeof r === 'number' ? r : 1;
  };
  /**
   * This iteration's PR. A merged or closed one from an earlier iteration isn't: the space starts its
   * next PR. One still open carries over, since the new iteration's work goes on it.
   */
  function current(space: Space): PullRequestRow | undefined {
    const pr = prOf(space.id);
    return pr && (pr.state === 'open' || roundOf(pr) >= space.iteration) ? pr : undefined;
  }
  /** A PR row in a few words (see PrSummary). */
  function summarize(pr: PullRequestRow): PrSummary {
    const d = dataOf(pr);
    return {
      number: pr.number,
      url: pr.url,
      state: pr.state,
      draft: pr.draft,
      review: d.review ?? 'none',
      checks: d.checks?.state ?? 'none',
    };
  }
  const sameSummary = (a: PrSummary, b: PrSummary) =>
    a.state === b.state && a.draft === b.draft && a.review === b.review && a.checks === b.checks;

  function patchPr(id: string, patch: Partial<PullRequestRow>, data?: (d: PrData) => void) {
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, id)).get()!;
    const d = { ...dataOf(row) };
    data?.(d);
    db.update(pullRequests)
      .set({ ...patch, data: d as unknown as Record<string, Json>, updatedAt: now() })
      .where(eq(pullRequests.id, id))
      .run();
  }

  function hostFor(space: Space): { host: CodeHostProvider; repo: RepoRef } {
    const project = deps.projects.summary(space.projectId);
    const found = deps.providers.codeHostFor(project.remoteUrl);
    const host = found ? deps.providers.find('code_host', found.provider) : undefined;
    if (!found || !host)
      throw new StruktError(
        'CONFLICT',
        "This project's remote isn't on a connected code host. Connect GitHub in Settings › Connections.",
      );
    return { host, repo: found.repo };
  }

  function can(
    host: CodeHostProvider,
    cap: 'createPr' | 'comments' | 'rerunChecks' | 'requestReview' | 'markReady',
  ) {
    if (!host.capabilities.has(cap))
      throw new StruktError('CONFLICT', `${host.displayName} can't do that from Strukt.`);
  }

  /**
   * Offline (D16.3): the action waits in the Outbox instead, and the caller shows the space's PR
   * as it is. From the Outbox itself, offline is an error: it stays there.
   */
  function heldOffline(viaOutbox: boolean, hold: HoldInput): boolean {
    if (!deps.outbox || !deps.travel?.offline()) return false;
    if (viaOutbox) throw offlineError('the code host');
    deps.outbox.hold(hold);
    return true;
  }

  /** Retries a host call that failed because the host was unavailable. */
  async function retry<T>(what: string, fn: () => Promise<T>, times = 3): Promise<T> {
    let last: unknown;
    for (let i = 0; i < times; i++) {
      try {
        return await fn();
      } catch (e) {
        last = e;
        if (!(e instanceof StruktError) || e.code !== 'UNAVAILABLE') throw e;
        // Offline: asking again only waits longer.
        if (e.details?.offline === true) throw e;
        if (i < times - 1) await new Promise((r) => setTimeout(r, retryDelay * (i + 1)));
      }
    }
    onError(last, what);
    throw last;
  }

  /** Why a space has nothing to open a PR with, and what to do about it. */
  const noCommits = (space: Space, state: BranchState) =>
    space.base === space.branch
      ? `This space works on ${space.branch} itself, its own base, so there is nothing to compare. Start a space on a new branch from ${space.branch} for this change.`
      : state.inBase.length
        ? `Every commit on ${space.branch} is already in ${space.base}. Commit a new change in the space, then open the PR.`
        : `${space.branch} has no commits that aren't in ${space.base}. Commit your change in the space, then open the PR.`;

  const gitOf = async (space: Space): Promise<BranchState | null> =>
    space.worktreePath ? branchState(space.worktreePath, space.base).catch(() => null) : null;

  /** Whether the space's project has a checks command. Without one, only you push or open its PR. */
  const hasChecks = (space: Space) =>
    commandsOf(deps.projects.get(space.projectId).commands.checks).length > 0;

  /** Refuses an agent or an automatic step on a project with no checks. */
  function handedToYou(space: Space, by: ActionBy): void {
    if (by === 'you' || hasChecks(space)) return;
    throw noChecksError();
  }

  /**
   * The Needs you card for a space that is ready to push but has no checks: once per commit, so
   * dismissing it holds until there is something new.
   */
  async function readyToPush(spaceId: string): Promise<void> {
    const space = spaces.get(spaceId);
    if (hasChecks(space) || openPr(spaceId)) return;
    const head = (await gitOf(space))?.head;
    if (!head || workflows.data(spaceId).readyToPushSha === head) return;
    workflows.patch(spaceId, (d) => {
      d.readyToPushSha = head;
    });
    workflows.closeCard(spaceId, 'ready_to_push');
    workflows.raiseCard(spaceId, 'ready_to_push', {
      kind: 'todo',
      title: `Ready to push ${space.branch}`,
      body: `${NO_CHECKS_NOTE} Push and Open draft PR are in the space's Review and PR panel.`,
      options: [],
    });
  }

  // Drafting -----------------------------------------------------------------------------------

  /** The description drafted for a commit, with the title and base an agent asked for. */
  interface SavedDraft {
    sha?: string;
    body?: string;
    source?: string;
    title?: string;
    base?: string;
  }

  async function draft(spaceId: string): Promise<PrDraft> {
    const space = spaces.get(spaceId);
    if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder yet.');
    const state = await branchState(space.worktreePath, space.base);
    const messages = await commitMessages(space.worktreePath, state.own);
    const project = deps.projects.get(space.projectId);
    const ticket = space.ticket?.key ?? null;
    const title = `${ticket ? `${ticket}: ` : ''}${space.title}`;
    let host: PrDraft['host'];
    try {
      const h = hostFor(space).host;
      host = { id: h.id, name: h.displayName };
    } catch {
      host = null;
    }
    const checks = deps.checks.forSha(spaceId, state.head);
    const saved = workflows.data(spaceId).prDraft as SavedDraft | undefined;
    const current = saved?.sha === state.head ? saved : undefined;
    let body = current?.body ?? '';
    let source: PrDraft['source'] = saved?.source === 'ai' ? 'ai' : 'local';
    if (!body) {
      ({ body, source } = await writeBody(space, messages, state));
      workflows.patch(spaceId, (d) => {
        d.prDraft = { sha: state.head, body, source };
      });
    }
    return {
      // What the agent asked for with open_draft_pr, on this commit.
      title: current?.title ?? title,
      body,
      base: current?.base ?? space.base,
      head: space.branch,
      commits: state.own.length,
      checks: (project.commands.checks ?? '').split('\n').filter(Boolean).join(', '),
      checksPassed: checks?.status === 'passed',
      noChecks: !hasChecks(space),
      host,
      ticket,
      source,
    };
  }

  /** The description: what changed and how to test it. The small model writes it when there is one. */
  async function writeBody(
    space: Space,
    messages: string[],
    state: BranchState,
    /** An agent's own description, kept as it is when it has both sections, else adapted. */
    given?: string,
  ): Promise<{ body: string; source: 'ai' | 'local' }> {
    if (given !== undefined && hasExplanation(given)) return { body: `${given.trim()}\n`, source: 'ai' };
    const small = trackedSmall(deps.providers.find('small_model'), deps.calls, {
      name: 'PR description',
      purpose: 'strukt',
      spaceId: space.id,
    });
    const steps = `1. Check out \`${space.branch}\` and run the project's checks.\n2. Try the change described above.`;
    const local = () => {
      const [first = space.title, ...rest] = messages.flatMap((m) => m.split('\n\n'));
      const summary = [first.split('\n')[0], ...rest.slice(0, 2)].filter(Boolean).join('\n\n');
      const plain = `## What changed\n${summary || space.title}\n\n## How to test\n${steps}\n`;
      const text = given?.trim() ?? '';
      if (!text) return plain;
      // The agent's words stay: the missing section is added around them.
      let out = /^#{1,6}\s*what changed\s*$/im.test(text) ? text : `## What changed\n${text}`;
      if (!/^#{1,6}\s*how to test\s*$/im.test(out)) out = `${out}\n\n## How to test\n${steps}`;
      if (hasExplanation(out)) return `${out.trim()}\n`;
      return `${plain}\n## Notes\n${text}\n`;
    };
    if (!small) return { body: local(), source: 'local' };
    try {
      const files = space.worktreePath
        ? (await git(['diff', '--stat', state.mergeBase, state.head], { cwd: space.worktreePath })).slice(
            0,
            4000,
          )
        : '';
      const r = await small.complete({
        system: prDescriptionSystem(settings.get({ spaceId: space.id })),
        prompt: `Title: ${space.title}\n${given?.trim() ? `The agent's description, to keep and fit into the two sections:\n${given.trim()}\n\n` : ''}Commits:\n${messages.join('\n---\n')}\n\nFiles:\n${files}`,
        maxTokens: 600,
      });
      const text = r.text.trim();
      if (hasExplanation(text)) return { body: `${text}\n`, source: 'ai' };
    } catch (e) {
      onError(e, 'drafting a PR description');
    }
    return { body: local(), source: 'local' };
  }

  // Pushing and opening ----------------------------------------------------------------------

  /** How a draft PR an agent asked for ended: what its open_draft_pr call waits on. */
  type AgentPrOutcome =
    | { kind: 'opened'; url: string }
    | { kind: 'queued' }
    | { kind: 'declined' }
    | { kind: 'failed'; text: string };
  const agentWaits = new Map<string, ((outcome: AgentPrOutcome) => void)[]>();

  /** Tells the agent's waiting open_draft_pr call how it ended. Nothing when none waits. */
  function settleAgent(spaceId: string, outcome: AgentPrOutcome): void {
    const waiting = agentWaits.get(spaceId);
    if (!waiting) return;
    agentWaits.delete(spaceId);
    for (const wake of waiting) wake(outcome);
  }

  /**
   * The agent's open_draft_pr (D7.8): checks the branch is pushed at the space's commit, keeps the
   * description's two sections, then asks you with the Open a draft PR? card and waits. Your
   * answer opens it through the same path as the card a workflow raises (the Outbox when
   * offline). It only ever opens a draft. Returns the text the agent reads.
   */
  async function agentOpenDraft(
    spaceId: string,
    input: { title: string; body: string; base?: string },
  ): Promise<{ text: string; isError?: true }> {
    const bad = (text: string) => ({ text, isError: true as const });
    const space = spaces.get(spaceId);
    if (!settings.get({ spaceId })['prs.openDraft'])
      return bad(
        'Draft PRs from Strukt are off for this space (Settings › Pull requests). Tell the user the branch is ready for a PR.',
      );
    const known = openPr(spaceId);
    if (known) return { text: `A PR is already open for ${space.branch}: ${known.url}` };
    const { host, repo } = hostFor(space);
    can(host, 'createPr');
    const state = await gitOf(space);
    if (!state) return bad(`Strukt couldn't compare ${space.branch} with its base ${space.base}.`);
    if (!state.own.length) return bad(noCommits(space, state));
    if (state.dirty.length)
      return bad('Commit or discard the changes first, then call push_branch. The PR gets the exact commit.');
    const remote = (
      await git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${space.branch}^{commit}`], {
        cwd: space.worktreePath!,
      }).catch(() => '')
    ).trim();
    if (remote !== state.head)
      return bad(
        `${space.branch} isn't pushed at ${state.head.slice(0, 7)} yet. Call push_branch first, then open_draft_pr again.`,
      );
    const base = input.base ?? space.base;
    if (base === space.branch) return bad(`${space.branch} can't merge into itself. Give another base.`);
    // A PR opened elsewhere for this branch (by hand, or an earlier iteration): its link is the answer.
    if (!deps.travel?.offline()) {
      const there = await host.prForBranch(repo, space.branch).catch(() => null);
      if (there?.state === 'open') return { text: `A PR is already open for ${space.branch}: ${there.url}` };
    }
    const messages = await commitMessages(space.worktreePath!, state.own);
    const { body } = await writeBody(space, messages, state, input.body);
    workflows.patch(spaceId, (d) => {
      d.prDraft = { sha: state.head, body, source: 'ai', title: input.title, base };
    });
    const answer = new Promise<AgentPrOutcome>((resolve) => {
      const waiting = agentWaits.get(spaceId);
      if (waiting) waiting.push(resolve);
      else agentWaits.set(spaceId, [resolve]);
    });
    // One card at a time: a second call while the first waits shares its card.
    if (agentWaits.get(spaceId)!.length === 1) {
      // A card a workflow raised may be held for this turn to end, which this call waits on.
      workflows.closeCard(spaceId, 'open_pr');
      workflows.raiseCard(spaceId, 'open_pr', {
        title: 'Open a draft PR?',
        body: `The agent asks to open ${space.branch} into ${base} as a draft: ${input.title}. To change the title or description first, use Open a draft PR in the space. Marking it ready stays yours.`,
        options: [{ label: 'Open draft PR' }, { label: 'Not yet' }],
        blocking: true,
      });
    }
    const outcome = await answer;
    switch (outcome.kind) {
      case 'opened':
        return {
          text: `Opened the draft PR: ${outcome.url}. Marking it ready, approving and merging stay with the user.`,
        };
      case 'queued':
        return {
          text: 'The user said yes. Strukt is offline, so the draft PR waits in the Outbox and opens when the user sends it.',
        };
      case 'declined':
        return { text: 'Not opened. The user declined.' };
      case 'failed':
        return bad(`The draft PR didn't open. ${outcome.text}`);
    }
  }

  async function waitForChecks(spaceId: string, sha: string): Promise<void> {
    let run = deps.checks.forSha(spaceId, sha);
    if (!run || !['passed', 'queued', 'running'].includes(run.status)) run = await deps.checks.start(spaceId);
    // The run ends on its own: its commands have their own time limits (a timed-out run ends as
    // timed_out), and Stop or a daemon stop ends it as stopped.
    const r = await deps.checks.finished(run.id);
    if (r.status === 'passed') return;
    throw new StruktError(
      'CONFLICT',
      checksFailureText(sha, r, 'Nothing was pushed. Fix it, commit, then open the PR again.'),
      { details: { runId: r.id, sha, lastLines: checksFailure(r).lines } },
    );
  }

  /** Pushes the space's branch through the hardened push path (checks bound to the commit). */
  async function push(spaceId: string, force: boolean, by: ActionBy): Promise<PushResult> {
    return retry('pushing', () => deps.pushes.push({ spaceId, force }, by));
  }

  async function open(
    input: z.input<typeof OpenPrInput>,
    viaOutbox = false,
    by: ActionBy = 'strukt',
  ): Promise<PrView> {
    const { spaceId, title, body, runChecks, base: asked } = OpenPrInput.parse(input);
    const space = spaces.get(spaceId);
    const base = asked ?? space.base;
    handedToYou(space, by);
    const checked = hasChecks(space);
    if (openPr(spaceId)) throw new StruktError('CONFLICT', 'This space already has an open PR.');
    // Opened again from the merged branch, a PR would carry the merged work a second time.
    const merged = current(space);
    if (merged?.state === 'merged')
      throw new StruktError(
        'CONFLICT',
        `#${merged.number} already merged. Start a new PR in this space to open another.`,
      );
    const { host, repo } = hostFor(space);
    can(host, 'createPr');
    const state = await gitOf(space);
    if (!state)
      throw new StruktError(
        'CONFLICT',
        space.worktreePath
          ? `Strukt couldn't compare ${space.branch} with its base ${space.base}. Check that ${space.base} exists, then try again.`
          : 'This space has no folder yet.',
      );
    if (!state.own.length) throw new StruktError('CONFLICT', noCommits(space, state));
    if (state.dirty.length)
      throw new StruktError(
        'CONFLICT',
        'Commit or discard your changes first. The PR gets the exact commit.',
      );
    if (
      heldOffline(viaOutbox, {
        kind: 'open_pr',
        key: `open_pr:${spaceId}`,
        spaceId,
        title: `Open a draft PR: ${title}`,
        detail: `${repo.owner}/${repo.name} on ${host.displayName}, ${space.branch} into ${base}. ${checked ? 'The checks run first.' : 'No checks set for this project.'}`,
        payload: { spaceId, title, body, runChecks, base },
      })
    ) {
      settleAgent(spaceId, { kind: 'queued' });
      return view(spaceId);
    }
    if (runChecks && checked) await waitForChecks(spaceId, state.head);
    const pushed = await push(spaceId, false, by);
    // A PR from an earlier iteration may already exist for this branch.
    const existing = await retry('finding the PR', () => host.prForBranch(repo, space.branch)).catch(
      () => null,
    );
    const status =
      existing && existing.state === 'open'
        ? existing
        : await retry('opening the PR', () =>
            host.createDraftPr!(repo, { head: space.branch, base, title, body }),
          );
    const id = newId('pr');
    db.insert(pullRequests)
      .values({
        id,
        spaceId,
        provider: host.id,
        owner: repo.owner,
        name: repo.name,
        number: status.number,
        url: status.url,
        title: status.title,
        body: status.body ?? body,
        state: status.state,
        draft: status.draft,
        base: status.base,
        head: status.head,
        headSha: pushed.sha,
        data: {
          checks: status.checks,
          review: status.review,
          ciSince: now(),
          ciSha: pushed.sha,
          iteration: space.iteration,
        } as unknown as Record<string, Json>,
      })
      .onConflictDoUpdate({
        target: [pullRequests.provider, pullRequests.owner, pullRequests.name, pullRequests.number],
        set: { spaceId, headSha: pushed.sha, state: status.state, updatedAt: now() },
      })
      .run();
    db.update(spacesTable)
      .set({
        pr: { provider: host.id, id: String(status.number), key: `#${status.number}`, url: status.url },
        updatedAt: now(),
      })
      .where(eq(spacesTable.id, spaceId))
      .run();
    events.append({
      type: 'pr.opened',
      subjectType: 'space',
      subjectId: spaceId,
      data: { number: status.number, url: status.url, draft: status.draft, sha: pushed.sha },
    });
    workflows.closeCard(spaceId, 'ready_to_push');
    // Opened from the dialog while the card still asks: the card has nothing left to ask.
    workflows.closeCard(spaceId, 'open_pr');
    settleAgent(spaceId, { kind: 'opened', url: status.url });
    workflows.later(spaceId);
    return view(spaceId);
  }

  /** Pushes the space's newer commits to its open PR (after checks), and updates title or body. */
  async function update(
    input: z.input<typeof UpdatePrInput>,
    viaOutbox = false,
    by: ActionBy = 'strukt',
  ): Promise<PrView> {
    const { spaceId, title, body } = UpdatePrInput.parse(input);
    const space = spaces.get(spaceId);
    handedToYou(space, by);
    const checked = hasChecks(space);
    const pr = openPr(spaceId);
    if (!pr) throw new StruktError('CONFLICT', 'This space has no open PR.');
    const { host, repo } = hostFor(space);
    if (
      heldOffline(viaOutbox, {
        kind: 'update_pr',
        key: `update_pr:${spaceId}`,
        spaceId,
        title: `Update PR #${pr.number}`,
        detail: `Pushes newer commits${checked ? ' after the checks' : ''}${title !== undefined || body !== undefined ? ' and changes the title or description' : ''}.`,
        payload: {
          spaceId,
          ...(title !== undefined ? { title } : {}),
          ...(body !== undefined ? { body } : {}),
        },
      })
    )
      return view(spaceId);
    const state = await gitOf(space);
    if (state && state.head !== pr.headSha) {
      if (state.dirty.length)
        throw new StruktError('CONFLICT', 'Commit or discard the uncommitted changes first.');
      if (checked) await waitForChecks(spaceId, state.head);
      const pushed = await push(spaceId, true, by);
      patchPr(pr.id, { headSha: pushed.sha }, (d) => {
        d.ciSince = now();
        d.ciSha = pushed.sha;
      });
    }
    if (title !== undefined || body !== undefined) {
      can(host, 'createPr');
      const s = await retry('updating the PR', () =>
        host.updatePr!(repo, pr.number, {
          ...(title ? { title } : {}),
          ...(body !== undefined ? { body } : {}),
        }),
      );
      patchPr(pr.id, { title: s.title, body: s.body ?? body ?? pr.body });
    }
    events.append({
      type: 'pr.updated',
      subjectType: 'space',
      subjectId: spaceId,
      data: { number: pr.number },
    });
    return view(spaceId);
  }

  /** Squashes the branch's own commits into one (the one-commit rule). Local only. */
  async function squash(input: z.input<typeof SquashInput>): Promise<{ sha: string; commits: number }> {
    const { spaceId, message } = SquashInput.parse(input);
    const space = spaces.get(spaceId);
    const cwd = space.worktreePath;
    if (!cwd) throw new StruktError('CONFLICT', 'This space has no folder yet.');
    if (deps.isBusy(spaceId)) throw new StruktError('CONFLICT', 'Wait for the AI turn to end, then squash.');
    const state = await branchState(cwd, space.base);
    if (state.dirty.length)
      throw new StruktError('CONFLICT', 'Commit or discard the uncommitted changes first.');
    if (state.own.length < 2) return { sha: state.head, commits: state.own.length };
    const messages = await commitMessages(cwd, state.own);
    const text = message ?? messages[0] ?? space.title;
    await git(['reset', '--soft', state.mergeBase], { cwd });
    await git(['commit', '--quiet', '--no-verify', '-F', '-'], { cwd, input: `${text}\n` });
    const sha = (await git(['rev-parse', 'HEAD'], { cwd })).trim();
    events.append({
      type: 'space.squashed',
      subjectType: 'space',
      subjectId: spaceId,
      data: { from: state.own.length, sha },
    });
    workflows.later(spaceId);
    return { sha, commits: 1 };
  }

  // Watching (D10.5) ---------------------------------------------------------------------------

  async function fetchBase(space: Space): Promise<void> {
    if (!space.worktreePath) return;
    const remote = deps.projects.summary(space.projectId).remoteUrl;
    if (!remote) return;
    await hardenedGit(
      ['fetch', '--quiet', remote, `+refs/heads/${space.base}:refs/remotes/origin/${space.base}`],
      {
        cwd: space.worktreePath,
        timeoutMs: 60_000,
      },
    ).catch((e: unknown) => {
      if (!(e instanceof GitError)) throw e;
    });
  }

  /** Reads the PR's state from the host and acts on what changed. */
  async function refresh(spaceId: string): Promise<PrView> {
    const space = spaces.get(spaceId);
    const pr = prOf(spaceId);
    if (!pr || pr.state !== 'open') return view(spaceId);
    const { host, repo } = hostFor(space);
    let status: PrStatus;
    let comments: PrComment[] = [];
    try {
      status = await retry('reading the PR', () => host.prStatus(repo, pr.number), 2);
      if (host.capabilities.has('comments') && host.listPrComments)
        comments = await host.listPrComments(repo, pr.number);
    } catch (e) {
      patchPr(pr.id, {}, (d) => {
        d.error = e instanceof Error ? e.message : String(e);
        d.polledAt = now();
      });
      return view(spaceId);
    }
    const me = await host
      .whoami()
      .then((w) => w.name)
      .catch(() => '');
    const seen = new Set(dataOf(pr).seen ?? []);
    const fresh = comments.filter((c) => !seen.has(c.id) && !c.bot && c.author !== me);
    const before = summarize(pr);
    patchPr(
      pr.id,
      {
        state: status.state,
        draft: status.draft,
        base: status.base,
        title: status.title,
        ...(status.body !== undefined ? { body: status.body } : {}),
      },
      (d) => {
        const head = status.headSha ?? pr.headSha;
        if (d.ciRunsSha !== head) d.ciRuns = {};
        d.ciRunsSha = head;
        d.ciRuns = ciRunEvents(spaceId, pr.number, d.ciRuns ?? {}, status.checks.items);
        d.checks = status.checks;
        d.review = status.review;
        d.reviewers = status.reviewers ?? [];
        d.mergeable = status.mergeable;
        d.behindBy = status.behindBy ?? 0;
        d.polledAt = now();
        delete d.error;
        d.seen = comments.map((c) => c.id);
        d.newComments = [
          ...(d.newComments ?? []),
          ...fresh.map((c) => ({
            author: c.author,
            body: c.body.slice(0, 2000),
            ...(c.path ? { path: c.path } : {}),
            ...(c.line ? { line: c.line } : {}),
          })),
        ].slice(-50);
      },
    );
    const after = summarize(prOf(spaceId)!);
    // Draft or ready, the review decision and the checks: the shell's words for the space follow.
    if (!sameSummary(before, after))
      events.append({
        type: 'pr.status_changed',
        subjectType: 'space',
        subjectId: spaceId,
        data: {
          number: pr.number,
          state: after.state,
          draft: after.draft,
          review: after.review,
          checks: after.checks,
        },
      });
    if (status.state !== 'open') {
      closed(space, prOf(spaceId)!, status.state);
      return view(spaceId);
    }
    await fetchBase(space);
    await watch(spaces.get(spaceId), prOf(spaceId)!);
    workflows.later(spaceId);
    return view(spaceId, comments);
  }

  const WATCH = ['checks', 'conflicts', 'behind', 'changes_requested', 'comments', 'budget'] as const;

  function issuesOf(pr: PullRequestRow): PrIssue[] {
    const d = dataOf(pr);
    const out: PrIssue[] = [];
    const failing = (d.checks?.items ?? []).filter((c) => c.state === 'failing');
    const real = failing.filter((c) => !c.failure);
    const budget = failing.filter((c) => c.failure === 'budget');
    if (real.length)
      out.push({ kind: 'checks', blocking: true, text: `CI failed: ${real.map((c) => c.name).join(', ')}.` });
    if (budget.length)
      out.push({
        kind: 'budget',
        blocking: true,
        text: "CI didn't run: the account's CI minutes or spending limit ran out. Strukt retries every 30 minutes.",
      });
    if (d.mergeable === false)
      out.push({ kind: 'conflicts', blocking: true, text: `It has merge conflicts with ${pr.base}.` });
    if ((d.behindBy ?? 0) > 0)
      out.push({
        kind: 'behind',
        blocking: false,
        text: `${d.behindBy} commit${d.behindBy === 1 ? '' : 's'} behind ${pr.base}.`,
      });
    if (d.review === 'changes_requested') {
      const who = (d.reviewers ?? []).filter((r) => r.state === 'changes_requested').map((r) => r.login);
      out.push({
        kind: 'changes_requested',
        blocking: true,
        text: `${who.join(', ') || 'A reviewer'} asked for changes.`,
      });
    }
    if (d.newComments?.length)
      out.push({
        kind: 'comments',
        blocking: false,
        text: `${d.newComments.length} new comment${d.newComments.length === 1 ? '' : 's'} from ${[...new Set(d.newComments.map((c) => c.author))].join(', ')}.`,
      });
    return out;
  }

  /** Cards, and what goes straight to the space, for an open PR's issues. */
  async function watch(space: Space, pr: PullRequestRow): Promise<void> {
    const s = settings.get({ spaceId: space.id });
    const issues = issuesOf(pr);
    const d = dataOf(pr);
    const sha = pr.headSha;
    // Conflicts: straight to the space when "fix merge conflicts automatically" is on.
    const conflicts = issues.find((i) => i.kind === 'conflicts');
    const handled = new Set<string>();
    if (conflicts && s['prs.fixConflicts'] && deps.conversing(space.id)) {
      handled.add('conflicts');
      await sendOnce(
        space.id,
        `conflicts:${sha}`,
        `Strukt: the PR has merge conflicts with ${pr.base}. Rebase this branch onto origin/${pr.base}, resolve them, keep the work as one commit, and say when it is done.`,
      );
    }
    const behind = issues.find((i) => i.kind === 'behind');
    if (behind && s['prs.keepUpToDate'] && deps.conversing(space.id)) {
      handled.add('behind');
      await sendOnce(
        space.id,
        `behind:${d.behindBy ?? 0}:${sha}`,
        `Strukt: the branch is ${behind.text.replace(/\.$/, '')}. Rebase it onto origin/${pr.base} and keep the work as one commit.`,
      );
    }
    // Infra failures: rerun once per commit.
    const infra = (d.checks?.items ?? []).filter((c) => c.state === 'failing' && c.failure === 'infra');
    if (infra.length && !d.reruns?.[sha])
      await rerun(space, pr, infra, (x) => ((x.reruns ??= {})[sha] = true));
    // Budget: one notice a day, a retry every 30 minutes.
    const budget = (d.checks?.items ?? []).filter((c) => c.state === 'failing' && c.failure === 'budget');
    if (budget.length) {
      if (!d.budgetRetryAt || now() - d.budgetRetryAt >= BUDGET_RETRY_MS)
        await rerun(space, pr, budget, (x) => (x.budgetRetryAt = now()));
      if (!d.budgetNoticeAt || now() - d.budgetNoticeAt >= DAY) {
        patchPr(pr.id, {}, (x) => (x.budgetNoticeAt = now()));
        workflows.closeCard(space.id, 'watch:budget');
        workflows.raiseCard(space.id, 'watch:budget', {
          kind: 'watch',
          title: `CI didn't run on #${pr.number}`,
          body: "The account's CI minutes or spending limit ran out. Strukt retries every 30 minutes and tells you again tomorrow if it still can't run.",
          options: [],
        });
      }
    } else workflows.closeCard(space.id, 'watch:budget');

    const mode = s['prs.watch'];
    for (const kind of WATCH) {
      if (kind === 'budget') continue;
      const issue = issues.find((i) => i.kind === kind);
      const show =
        issue && !handled.has(kind) && (mode === 'everything' || (mode === 'blocks_merge' && issue.blocking));
      if (!show) {
        workflows.closeCard(space.id, `watch:${kind}`);
        continue;
      }
      workflows.raiseCard(space.id, `watch:${kind}`, {
        kind: 'watch',
        title: `#${pr.number} ${issue.text}`,
        body: watchBody(kind),
        options:
          kind === 'conflicts' || kind === 'checks' || kind === 'changes_requested' || kind === 'comments'
            ? [{ label: 'Send to the AI' }, { label: 'I’ll handle it' }]
            : [{ label: 'Update branch' }, { label: 'Not now' }],
      });
    }
  }

  const watchBody = (kind: string) =>
    ({
      checks: 'Send the failing checks to the AI to fix, or look yourself.',
      conflicts: 'Send the conflicts to the AI, or resolve them yourself.',
      behind: 'Update branch rebases on the base and force-pushes safely after the checks pass.',
      changes_requested: 'Send the requested changes to the AI. Re-request review once it is green.',
      comments: 'Send the comments to the AI, or answer them on the PR.',
    })[kind] ?? '';

  async function sendOnce(spaceId: string, key: string, text: string): Promise<void> {
    const d = workflows.data(spaceId);
    if (d.fixes[key]) return;
    workflows.patch(spaceId, (x) => {
      x.fixes[key] = 1;
    });
    await deps.send(spaceId, text);
  }

  async function rerun(space: Space, pr: PullRequestRow, checks: PrCheck[], mark: (d: PrData) => void) {
    const { host, repo } = hostFor(space);
    if (!host.capabilities.has('rerunChecks') || !host.rerunChecks) return;
    patchPr(pr.id, {}, mark);
    await retry('rerunning checks', () => host.rerunChecks!(repo, checks)).catch(() => {});
    events.append({
      type: 'pr.checks_rerun',
      subjectType: 'space',
      subjectId: space.id,
      data: { number: pr.number, checks: checks.map((c) => c.name) },
    });
  }

  for (const kind of WATCH)
    workflows.onCard(`watch:${kind}`, async (spaceId, choice) => {
      if (choice !== 0) return;
      if (kind === 'behind')
        await updateBranch(spaceId, undefined, false, 'you').catch((e: unknown) =>
          onError(e, 'updating the branch'),
        );
      else await sendIssue(spaceId, kind);
    });

  /** Sends an open PR's issue to the space's agent. */
  async function sendIssue(spaceId: string, kind: (typeof WATCH)[number]): Promise<void> {
    const pr = openPr(spaceId);
    if (!pr) return;
    const d = dataOf(pr);
    const lines: string[] = [`Strukt: on PR #${pr.number}:`];
    if (kind === 'checks')
      lines.push(
        `CI failed: ${(d.checks?.items ?? [])
          .filter((c) => c.state === 'failing' && !c.failure)
          .map((c) => `${c.name}${c.url ? ` (${c.url})` : ''}`)
          .join(', ')}. Find the cause, fix it and commit.`,
      );
    else if (kind === 'conflicts')
      lines.push(`It has merge conflicts. Rebase onto origin/${pr.base} and resolve them.`);
    else {
      lines.push(kind === 'changes_requested' ? 'A reviewer asked for changes:' : 'New comments:');
      for (const c of d.newComments ?? [])
        lines.push(`- ${c.author}${c.path ? ` on ${c.path}${c.line ? `:${c.line}` : ''}` : ''}: ${c.body}`);
      lines.push('Address them, commit, and say what you changed.');
      patchPr(pr.id, {}, (x) => (x.newComments = []));
    }
    await deps.send(spaceId, lines.join('\n'));
  }

  /**
   * CI runs for Activity › Runs (D15): a check that starts is `ci.run_started`, one that ends is
   * `ci.run_finished`; a check seen only once it ended gets both. Returns the runs still going.
   */
  function ciRunEvents(
    spaceId: string,
    number: number,
    seen: Record<string, { id: string; done: boolean }>,
    items: readonly { name: string; state: 'pending' | 'passing' | 'failing'; url?: string }[],
  ): Record<string, { id: string; done: boolean }> {
    const next = { ...seen };
    const at = now();
    for (const item of items) {
      let run = next[item.name];
      // Ended on this head already; a rerun shows as pending again and starts a new run.
      if (run?.done && item.state !== 'pending') continue;
      if (!run || run.done) {
        run = { id: `${number}:${item.name}:${at}`, done: false };
        events.append({
          type: 'ci.run_started',
          subjectType: 'space',
          subjectId: spaceId,
          data: { runId: run.id, name: item.name, pr: number, ...(item.url ? { url: item.url } : {}) },
        });
      }
      if (item.state !== 'pending') {
        events.append({
          type: 'ci.run_finished',
          subjectType: 'space',
          subjectId: spaceId,
          data: { runId: run.id, name: item.name, pr: number, passed: item.state === 'passing' },
        });
        run = { ...run, done: true };
      }
      next[item.name] = run;
    }
    return next;
  }

  function closed(space: Space, pr: PullRequestRow, state: 'merged' | 'closed') {
    for (const kind of WATCH) workflows.closeCard(space.id, `watch:${kind}`);
    workflows.closeCard(space.id, 'wrap_up');
    events.append({
      type: `pr.${state}`,
      subjectType: 'space',
      subjectId: space.id,
      data: { number: pr.number },
    });
    if (state === 'merged' && space.status !== 'done' && space.status !== 'archived')
      spaces.setStatus(space.id, 'done', 'pr_merged');
    if (state === 'merged')
      void retargetChildren(space).catch((e: unknown) => onError(e, 'retargeting stacked PRs'));
  }

  // Update branch, retarget, re-request -------------------------------------------------------

  /**
   * Rebases the branch on its base and force-pushes it safely (with a lease, after the checks
   * pass on the new commit). Never the host's merge button. Conflicts abort the rebase.
   */
  async function updateBranch(
    spaceId: string,
    onto?: { base: string; from: string },
    viaOutbox = false,
    by: ActionBy = 'strukt',
  ): Promise<PrView> {
    const space = spaces.get(spaceId);
    handedToYou(space, by);
    const checked = hasChecks(space);
    const cwd = space.worktreePath;
    if (!cwd) throw new StruktError('CONFLICT', 'This space has no folder yet.');
    // Rebasing needs the base fetched, and the push needs the host: both wait for the connection.
    if (
      !onto &&
      heldOffline(viaOutbox, {
        kind: 'update_branch',
        key: `update_branch:${spaceId}`,
        spaceId,
        title: `Update ${space.branch} with ${space.base}`,
        detail: checked
          ? 'Rebases on the base, runs the checks and force-pushes safely.'
          : 'Rebases on the base and force-pushes safely. No checks set for this project.',
        payload: { spaceId },
      })
    )
      return view(spaceId);
    if (deps.isBusy(spaceId))
      throw new StruktError('CONFLICT', 'Wait for the AI turn to end, then update the branch.');
    const state = await branchState(cwd, space.base);
    if (state.dirty.length)
      throw new StruktError('CONFLICT', 'Commit or discard the uncommitted changes first.');
    await fetchBase(space);
    const target = await baseRef(cwd, onto?.base ?? space.base);
    const args = onto ? ['rebase', '--quiet', '--onto', target, onto.from] : ['rebase', '--quiet', target];
    try {
      await git(args, { cwd, env: { GIT_EDITOR: 'true' } });
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
      await git(['rebase', '--abort'], { cwd }).catch(() => {});
      throw new StruktError(
        'CONFLICT',
        `Rebasing on ${onto?.base ?? space.base} hits conflicts. Nothing changed. Send it to the AI to resolve.`,
      );
    }
    events.append({
      type: 'space.rebased',
      subjectType: 'space',
      subjectId: spaceId,
      data: { onto: target },
    });
    const pr = openPr(spaceId);
    if (pr) {
      const head = (await git(['rev-parse', 'HEAD'], { cwd })).trim();
      if (checked) await waitForChecks(spaceId, head);
      const pushed = await push(spaceId, true, by);
      patchPr(pr.id, { headSha: pushed.sha }, (d) => {
        d.ciSince = now();
        d.ciSha = pushed.sha;
        d.behindBy = 0;
      });
    }
    workflows.later(spaceId);
    return view(spaceId);
  }

  /** Spaces stacked on one whose PR merged: their PR's base becomes the merged one's base. */
  async function retargetChildren(parent: Space): Promise<void> {
    const children = db.select().from(spacesTable).where(eq(spacesTable.stackedOn, parent.id)).all();
    for (const child of children) {
      if (child.status === 'archived' || child.status === 'done') continue;
      workflows.patch(child.id, (d) => {
        d.retarget = { from: parent.branch, to: parent.base };
      });
      // Without checks the move is yours: it pushes, so it waits on the card.
      if (settings.get({ spaceId: child.id })['prs.keepUpToDate'] && hasChecks(child))
        await retarget(child.id, false, 'strukt').catch((e: unknown) =>
          onError(e, 'retargeting a stacked space'),
        );
      else
        workflows.raiseCard(child.id, 'retarget', {
          title: `${parent.title} was merged. Move this PR onto ${parent.base}?`,
          body: `Rebases this branch onto ${parent.base} without ${parent.branch}'s commits, runs the checks, force-pushes safely and changes the PR's base.`,
          options: [{ label: `Move onto ${parent.base}` }, { label: 'Not now' }],
        });
    }
  }
  workflows.onCard('retarget', async (spaceId, choice) => {
    if (choice === 0) await retarget(spaceId, false, 'you').catch((e: unknown) => onError(e, 'retargeting'));
  });

  async function retarget(spaceId: string, viaOutbox = false, by: ActionBy = 'strukt'): Promise<PrView> {
    const space = spaces.get(spaceId);
    handedToYou(space, by);
    const move = workflows.data(spaceId).retarget as { from: string; to: string } | undefined;
    if (!move) throw new StruktError('CONFLICT', "This space's base hasn't merged.");
    if (
      heldOffline(viaOutbox, {
        kind: 'retarget',
        key: `retarget:${spaceId}`,
        spaceId,
        title: `Move ${space.branch} onto ${move.to}`,
        detail: `Rebases without ${move.from}'s commits, runs the checks, force-pushes and changes the PR's base.`,
        payload: { spaceId },
      })
    )
      return view(spaceId);
    const cwd = space.worktreePath;
    if (!cwd) throw new StruktError('CONFLICT', 'This space has no folder yet.');
    // The parent's commits are the ones between the new base and the old base branch.
    const fromRef = await baseRef(cwd, move.from);
    const mergeBase = (await git(['merge-base', 'HEAD', fromRef], { cwd })).trim();
    db.update(spacesTable)
      .set({ base: move.to, stackedOn: null, updatedAt: now() })
      .where(eq(spacesTable.id, spaceId))
      .run();
    await updateBranch(spaceId, { base: move.to, from: mergeBase }, false, by);
    const pr = openPr(spaceId);
    if (pr) {
      const { host, repo } = hostFor(space);
      await retry('changing the PR base', () => host.updatePr!(repo, pr.number, { base: move.to }));
      patchPr(pr.id, { base: move.to });
    }
    workflows.patch(spaceId, (d) => {
      delete d.retarget;
    });
    events.append({ type: 'pr.retargeted', subjectType: 'space', subjectId: spaceId, data: move });
    return view(spaceId);
  }

  async function rerequestReview(spaceId: string, viaOutbox = false): Promise<PrView> {
    const space = spaces.get(spaceId);
    const pr = openPr(spaceId);
    if (!pr) throw new StruktError('CONFLICT', 'This space has no open PR.');
    const d = dataOf(pr);
    if (d.checks?.state !== 'passing' && d.checks?.state !== 'none')
      throw new StruktError('CONFLICT', 'Re-request review once the checks are green.');
    const { host, repo } = hostFor(space);
    can(host, 'requestReview');
    const who = (d.reviewers ?? []).filter((r) => r.state === 'changes_requested').map((r) => r.login);
    // Sent from the Outbox after the review was re-requested elsewhere: nothing to do twice.
    if (!who.length && viaOutbox) return view(spaceId);
    if (!who.length) throw new StruktError('CONFLICT', 'Nobody asked for changes on this PR.');
    if (
      heldOffline(viaOutbox, {
        kind: 'rerequest_review',
        key: `rerequest_review:${spaceId}`,
        spaceId,
        title: `Re-request review on #${pr.number}`,
        detail: `Asks ${who.join(', ')} to review again.`,
        payload: { spaceId },
      })
    )
      return view(spaceId);
    await retry('re-requesting review', () => host.requestReview!(repo, pr.number, who));
    patchPr(pr.id, {}, (x) => {
      x.review = 'review_required';
      x.reviewers = (x.reviewers ?? []).map((r) =>
        who.includes(r.login) ? { ...r, state: 'review_required' as const } : r,
      );
    });
    workflows.closeCard(spaceId, 'watch:changes_requested');
    events.append({
      type: 'pr.review_rerequested',
      subjectType: 'space',
      subjectId: spaceId,
      data: { reviewers: who },
    });
    return view(spaceId);
  }

  /** Only ever from your click on Mark ready. The engine never calls this. */
  async function markReady(spaceId: string, viaOutbox = false): Promise<PrView> {
    const space = spaces.get(spaceId);
    const pr = openPr(spaceId);
    if (!pr) throw new StruktError('CONFLICT', 'This space has no open PR.');
    if (!pr.draft) return view(spaceId);
    const { host, repo } = hostFor(space);
    can(host, 'markReady');
    if (
      heldOffline(viaOutbox, {
        kind: 'mark_ready',
        key: `mark_ready:${spaceId}`,
        spaceId,
        title: `Mark #${pr.number} ready for review`,
        detail: `${repo.owner}/${repo.name} on ${host.displayName}. Reviewers are notified.`,
        payload: { spaceId },
      })
    )
      return view(spaceId);
    await host.markReady!(repo, pr.number);
    patchPr(pr.id, { draft: false });
    events.append({
      type: 'pr.marked_ready',
      subjectType: 'space',
      subjectId: spaceId,
      data: { number: pr.number },
    });
    return view(spaceId);
  }

  // The view ---------------------------------------------------------------------------------

  async function view(spaceId: string, comments: PrComment[] = []): Promise<PrView> {
    const space = spaces.get(spaceId);
    const pr = current(space);
    const retargetTo = (workflows.data(spaceId).retarget as { from: string; to: string } | undefined) ?? null;
    const waiting = deps.outbox?.list({ spaceId, sent: false }) ?? [];
    const outboxNext = waiting[0]
      ? `Waiting in the Outbox: ${waiting[0].title}. Send it when you're back online.`
      : null;
    if (!pr)
      return {
        pr: null,
        comments: [],
        issues: [],
        next: outboxNext ?? 'No PR yet.',
        actions: space.worktreePath && !waiting.some((w) => w.kind === 'open_pr') ? ['open'] : [],
        retarget: retargetTo,
        outbox: waiting,
        noChecks: !hasChecks(space),
      };
    const d = dataOf(pr);
    const issues = pr.state === 'open' ? issuesOf(pr) : [];
    const actions: PrView['actions'] = [];
    if (pr.state === 'open') {
      if ((d.behindBy ?? 0) > 0 || d.mergeable === false) actions.push('update_branch');
      const green = d.checks?.state === 'passing' || d.checks?.state === 'none';
      if (green && d.review === 'changes_requested') actions.push('rerequest_review');
      if (pr.draft) actions.push('mark_ready');
      if (retargetTo) actions.push('retarget');
    }
    return {
      pr: {
        number: pr.number,
        url: pr.url,
        title: pr.title,
        body: pr.body,
        state: pr.state,
        draft: pr.draft,
        base: pr.base,
        head: pr.head,
        headSha: pr.headSha,
        checks: d.checks ?? { state: 'none', items: [] },
        review: d.review ?? 'none',
        reviewers: d.reviewers ?? [],
        mergeable: d.mergeable ?? null,
        behindBy: d.behindBy ?? 0,
        polledAt: d.polledAt ?? null,
        error: d.error ?? null,
      },
      comments,
      issues,
      next: outboxNext ?? nextOf(space, pr, issues),
      actions,
      retarget: retargetTo,
      outbox: waiting,
      noChecks: !hasChecks(space),
    };
  }

  function nextOf(space: Space, pr: PullRequestRow, issues: PrIssue[]): string {
    if (pr.state === 'merged') return 'Merged. More to do? Start a new PR.';
    if (pr.state === 'closed') return 'The PR was closed. More to do? Start a new PR.';
    const d = dataOf(pr);
    const busy = deps.isBusy(space.id);
    if (d.review === 'changes_requested') {
      if (busy) return 'The requested changes are being addressed.';
      const checks = d.checks?.state ?? 'none';
      if (checks === 'none') return 'Re-request review.';
      return checks === 'passing'
        ? 'Checks are green. Re-request review.'
        : 'Answer the requested changes, then re-request review once the checks are green.';
    }
    const first = issues.find((i) => i.blocking) ?? issues[0];
    if (first) return first.text;
    if (d.checks?.state === 'pending') return 'Waiting for CI.';
    if (!pr.draft) return 'Waiting for review.';
    // No CI on the PR (or not read yet) isn't green: say only what is known.
    return d.checks?.state === 'passing'
      ? 'Checks are green. Mark it ready when you are happy.'
      : 'No CI checks on it. Mark it ready when you are happy.';
  }

  // Iterations -------------------------------------------------------------------------------------

  /** Every PR of the space, newest first, with the iteration it was opened in. */
  function history(spaceId: string): PrHistoryItem[] {
    return db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.spaceId, spaceId))
      .orderBy(desc(pullRequests.createdAt))
      .all()
      .map((pr) => ({
        number: pr.number,
        url: pr.url,
        title: pr.title,
        state: pr.state,
        draft: pr.draft,
        base: pr.base,
        head: pr.head,
        iteration: roundOf(pr),
        openedAt: pr.createdAt,
        updatedAt: pr.updatedAt,
      }));
  }

  /** The next iteration's branch: `feat-x` becomes `feat-x-2`, then `feat-x-3`, skipping names in use. */
  async function iterationBranch(cwd: string, branch: string, iteration: number): Promise<string> {
    // From the second iteration on, the trailing number is the one an earlier iteration added.
    const stem = iteration > 2 ? branch.replace(/-\d+$/, '') : branch;
    for (let n = iteration; ; n++) {
      const name = `${stem}-${n}`;
      if (!(await branchExists(cwd, name)) && !(await remoteBranchExists(cwd, name))) return name;
    }
  }

  /**
   * Moves a space whose PR merged onto a new branch from its updated base, carrying the commits
   * made after the merge, so the next PR holds only the new work. The merged branch stays as it
   * is. Returns the new branch.
   */
  async function branchPastMerge(space: Space, merged: PullRequestRow): Promise<string> {
    const cwd = space.worktreePath!;
    const state = await branchState(cwd, space.base);
    if (state.dirty.length)
      throw new StruktError(
        'CONFLICT',
        'Commit or discard the uncommitted changes first, then start the new PR.',
      );
    await fetchBase(space);
    const target = await baseRef(cwd, space.base);
    const after = (await gitOk(['merge-base', '--is-ancestor', merged.headSha, 'HEAD'], { cwd }))
      ? (await git(['rev-list', '--reverse', `${merged.headSha}..HEAD`], { cwd })).split('\n').filter(Boolean)
      : [];
    const name = await iterationBranch(cwd, space.branch, space.iteration + 1);
    // No upstream: the new branch is pushed under its own name, never into the base.
    await git(['switch', '--quiet', '--no-track', '-c', name, target], { cwd });
    if (after.length) {
      try {
        await git(['cherry-pick', ...after], { cwd, env: { GIT_EDITOR: 'true' } });
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
        await git(['cherry-pick', '--abort'], { cwd }).catch(() => {});
        await git(['switch', '--quiet', space.branch], { cwd }).catch(() => {});
        await git(['branch', '-D', name], { cwd }).catch(() => {});
        throw new StruktError(
          'CONFLICT',
          `The commits made after #${merged.number} merged conflict with ${space.base}. Nothing changed. Resolve them on ${space.branch} first.`,
        );
      }
    }
    return name;
  }

  /**
   * Starts the space's next iteration: its work came back (a ticket moved back from QA) or there is
   * more to do. With the last PR merged, the space moves to a new branch from the updated base
   * and opens a new PR when it's ready. With it still open, the work goes on that PR. Either way
   * the workflow goes back to building.
   */
  async function newIteration(spaceId: string, extra: Record<string, Json> = {}): Promise<Space> {
    const space = spaces.get(spaceId);
    if (space.status === 'archived')
      throw new StruktError('CONFLICT', `${space.title} is archived. Restore it to start another iteration.`);
    if (['new', 'setting_up', 'blocked'].includes(space.status))
      throw new StruktError('CONFLICT', `${space.title} isn't set up yet.`);
    if (deps.isBusy(spaceId))
      throw new StruktError('CONFLICT', 'Wait for the AI turn to end, then start the new iteration.');
    const last = prOf(spaceId);
    const open = last?.state === 'open' ? last : undefined;
    const branch =
      last?.state === 'merged' && space.worktreePath ? await branchPastMerge(space, last) : space.branch;
    const iteration = space.iteration + 1;
    database.transaction(() => {
      db.update(spacesTable)
        .set({
          iteration,
          branch,
          status: 'ready',
          ...(open ? {} : { pr: null }),
          updatedAt: now(),
        })
        .where(eq(spacesTable.id, spaceId))
        .run();
      events.append({
        type: 'space.iteration_started',
        subjectType: 'space',
        subjectId: spaceId,
        data: {
          iteration,
          after: last?.number ?? null,
          afterState: last?.state ?? null,
          branch,
          previousBranch: space.branch,
          ...extra,
        },
      });
    });
    for (const purpose of Object.keys(workflows.data(spaceId).cards)) workflows.closeCard(spaceId, purpose);
    const updated = spaces.get(spaceId);
    const phases = workflows.resolve(updated).phases;
    const build = phases.findIndex((p) => p.kind === 'build');
    workflows.patch(spaceId, (d) => {
      d.phase = build < 0 ? 0 : build;
      d.enteredAt = now();
      d.turns = 0;
      d.fixes = {};
      // The plan you approved holds. Approvals of commits and the wrap-up don't.
      d.approvals = d.approvals.plan ? { plan: d.approvals.plan } : {};
      delete d.prDraft;
      delete d.finishedAt;
      delete d.retarget;
    });
    workflows.later(spaceId);
    return updated;
  }

  // Requirements and phases (D10.4) ------------------------------------------------------------------

  workflows.registerRequirement('one_commit', async (ctx) => {
    if (!ctx.settings['prs.oneCommit']) return { status: 'skipped', reason: 'Turned off.' };
    const n = ctx.git?.own.length ?? 0;
    if (n === 1) return { status: 'passed', reason: 'One commit against the base.' };
    if (n === 0) return { status: 'pending', reason: 'No commits yet.' };
    const kept = ctx.data.approvals.one_commit;
    if (approvalHolds(kept, ctx.git?.head))
      return { status: 'skipped', reason: `You chose to keep ${n} commits.` };
    if (kept)
      return {
        status: 'waiting',
        reason: `${n} commits, with new ones since you chose to keep them. Squash them into one, or approve again.`,
        action: 'approve',
      };
    return {
      status: 'waiting',
      reason: `${n} commits. Squash them into one, or approve keeping them.`,
      action: 'approve',
    };
  });

  workflows.registerRequirement('explanation', async (ctx) => {
    if (!ctx.settings['ai.explain']) return { status: 'skipped', reason: 'Turned off.' };
    if (ctx.space.runMode === 'fast') return { status: 'skipped', reason: 'Fast skips the explanation.' };
    const pr = prOf(ctx.space.id);
    if (pr && pr.state === 'open') {
      if (hasExplanation(pr.body))
        return { status: 'passed', reason: 'The description has a summary and How to test.' };
      return { status: 'failed', reason: 'The PR description needs a summary and a How to test section.' };
    }
    const saved = ctx.data.prDraft as { sha?: string; body?: string } | undefined;
    if (saved?.body && hasExplanation(saved.body))
      return { status: 'passed', reason: 'The drafted description has How to test.' };
    return { status: 'pending', reason: 'Written with the PR description.' };
  });

  workflows.registerRequirement('wrap_up_note', async (ctx) => {
    if (!ctx.settings['requirements.wrapUpNote']) return { status: 'skipped', reason: 'Turned off.' };
    if (!ctx.space.ticket) return { status: 'skipped', reason: 'No ticket.' };
    const pr = prOf(ctx.space.id);
    if (pr && dataOf(pr).wrapUpAt)
      return { status: 'passed', reason: `Commented on ${ctx.space.ticket.key ?? 'the ticket'}.` };
    if (!trackerFor(ctx.space))
      return { status: 'waiting', reason: "Connect the ticket's tracker to post the comment." };
    return { status: 'waiting', reason: `Confirm the comment on ${ctx.space.ticket.key ?? 'the ticket'}.` };
  });

  function trackerFor(space: Space): TrackerProvider | undefined {
    const key = space.ticket?.key;
    if (!key) return undefined;
    const item = db
      .select({ provider: workItems.provider })
      .from(workItems)
      .where(eq(workItems.key, key))
      .get();
    const project = deps.projects.get(space.projectId);
    const ids = [
      item?.provider,
      space.ticket?.provider,
      ...project.trackers.map((t) => t.integrationId),
    ].filter((x): x is string => Boolean(x));
    for (const id of ids) {
      const t = deps.providers.find('tracker', id);
      if (t && t.capabilities.has('comment')) return t;
    }
    // Else the tracker that recognizes the key (a ticket you typed in yourself).
    return deps.providers
      .all('tracker')
      .find((t) => t.capabilities.has('comment') && t.parseKey(key) === key);
  }

  /** The wrap-up note: PR link, a few sentences, and whether it needs publishing before QA. */
  function wrapUpText(space: Space, pr: PullRequestRow): string {
    const summary =
      pr.body
        .replace(/^#{1,6}.*$/gm, '')
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .find(Boolean) ?? space.title;
    const sentences = summary
      .split(/(?<=[.!?])\s+/)
      .slice(0, 3)
      .join(' ');
    const env = space.environmentId ? deps.environments.get(space.environmentId) : undefined;
    const decided = deps.decisions?.(space.id) ?? [];
    return [
      `Draft PR: ${pr.url}`,
      '',
      sentences,
      ...(env?.cmsWorkspace ? ['', 'Needs publish before QA.'] : []),
      ...(decided.length ? ['', 'Decided for you along the way:', ...decided.map((d) => `- ${d}`)] : []),
    ].join('\n');
  }

  /** Fast mode's wrap-up card: what it skipped, and which to run now (D5.7). */
  const FAST_RUNS = [
    { label: 'Run the review', commands: ['look-over'] },
    { label: 'Check it works', commands: ['try-it'] },
    { label: 'Write the explanation', commands: ['walkthrough'] },
    { label: 'All three', commands: ['look-over', 'try-it', 'walkthrough'] },
    { label: 'None', commands: [] },
  ] as const;
  function fastDoneCard(space: Space) {
    const decided = deps.decisions?.(space.id) ?? [];
    workflows.raiseCard(space.id, 'fast_done', {
      kind: 'fast_done',
      title: `${space.title} is done in Fast mode. Run any of what it skipped?`,
      body: [
        'Fast mode skipped the plan, the review, the preview check and the explanation.',
        ...(decided.length ? ['', 'Decided for you:', ...decided.map((d) => `- ${d}`)] : []),
      ].join('\n'),
      options: FAST_RUNS.map((r) => ({ label: r.label })),
    });
  }
  workflows.onCard('fast_done', async (spaceId, choice) => {
    const run = choice === null ? undefined : FAST_RUNS[choice];
    if (!run?.commands.length) return;
    await deps.send(spaceId, run.commands.map((c) => struktCommandText(c)).join('\n\n'));
  });

  /** Posts the wrap-up note you confirmed; offline, it waits in the Outbox. */
  async function postWrapUp(spaceId: string, viaOutbox = false): Promise<void> {
    const space = spaces.get(spaceId);
    const pr = openPr(spaceId);
    const tracker = trackerFor(space);
    if (!pr || !tracker || !space.ticket?.key) return;
    // Posted already (from the Outbox after a retry, say): once is enough.
    if (dataOf(pr).wrapUpAt) return;
    if (
      heldOffline(viaOutbox, {
        kind: 'wrap_up_note',
        key: `wrap_up_note:${spaceId}`,
        spaceId,
        title: `Post the wrap-up note on ${space.ticket.key}`,
        detail: `Links PR #${pr.number} on ${tracker.displayName}.`,
        payload: { spaceId },
      })
    )
      return;
    await retry('posting the wrap-up note', () => tracker.comment(space.ticket!.key!, wrapUpText(space, pr)));
    patchPr(pr.id, {}, (d) => (d.wrapUpAt = now()));
    events.append({
      type: 'pr.wrap_up_posted',
      subjectType: 'space',
      subjectId: spaceId,
      data: { ticket: space.ticket.key },
    });
  }
  workflows.onCard('wrap_up', async (spaceId, choice) => {
    if (choice === 0) await postWrapUp(spaceId);
  });

  // The Outbox sends what waited, through the same paths (D16.3).
  if (deps.outbox) {
    const ob = deps.outbox;
    const sid = (p: Record<string, Json>) => String(p.spaceId);
    ob.register('open_pr', async (p) => {
      await open(
        {
          spaceId: sid(p),
          title: String(p.title),
          body: String(p.body),
          runChecks: p.runChecks !== false,
          ...(typeof p.base === 'string' ? { base: p.base } : {}),
        },
        true,
        'you',
      );
    });
    ob.register('update_pr', async (p) => {
      await update(
        {
          spaceId: sid(p),
          ...(typeof p.title === 'string' ? { title: p.title } : {}),
          ...(typeof p.body === 'string' ? { body: p.body } : {}),
        },
        true,
        'you',
      );
    });
    ob.register('update_branch', async (p) => void (await updateBranch(sid(p), undefined, true, 'you')));
    ob.register('retarget', async (p) => void (await retarget(sid(p), true, 'you')));
    ob.register('rerequest_review', async (p) => void (await rerequestReview(sid(p), true)));
    ob.register('mark_ready', async (p) => void (await markReady(sid(p), true)));
    ob.register('wrap_up_note', async (p) => postWrapUp(sid(p), true));
  }

  workflows.onCard('open_pr', async (spaceId, choice) => {
    if (choice !== 0) {
      settleAgent(spaceId, { kind: 'declined' });
      return;
    }
    try {
      const d = await draft(spaceId);
      await open({ spaceId, title: d.title, body: d.body, runChecks: true, base: d.base }, false, 'you');
    } catch (e) {
      onError(e, 'opening the draft PR');
      const text = e instanceof Error ? e.message : String(e);
      settleAgent(spaceId, { kind: 'failed', text });
      workflows.raiseCard(spaceId, 'open_pr_failed', {
        kind: 'todo',
        title: "The draft PR didn't open",
        body: text,
        options: [],
      });
    }
  });

  const openRequirement = (requirements: RequirementResult[]) =>
    requirements.find((g) => !requirementPasses(g.status));

  workflows.registerPhase('open_pr', {
    async enter(ctx) {
      if (ctx.git?.own.length) await draft(ctx.space.id).catch((e: unknown) => onError(e, 'drafting the PR'));
    },
    async step(ctx, requirements) {
      // Run CI once: interim commits (before a squash, while the explanation is written) aren't
      // checked; the checks run on the final commit, once every other requirement of the phase passes.
      const otherOpen = openRequirement(requirements.filter((g) => g.requirement !== 'local_checks'));
      const once = ctx.settings['prs.runCiOnce'];
      if (!once || !otherOpen)
        await deps.checks.drive(
          ctx.space.id,
          requirements.find((g) => g.requirement === 'local_checks'),
          ctx.git?.head,
        );
      if (!ctx.data.prDraft && ctx.git?.own.length && !ctx.busy)
        await draft(ctx.space.id).catch((e: unknown) => onError(e, 'drafting the PR'));
      // No checks: the push and the PR are yours. Once the other requirements pass, a card says so.
      if (!hasChecks(ctx.space)) {
        if (openPr(ctx.space.id)) return { done: true, next: 'The draft PR is open.' };
        if (otherOpen)
          return {
            done: false,
            next: `${otherOpen.label}: ${otherOpen.reason}`,
            waiting: otherOpen.status === 'waiting',
          };
        await readyToPush(ctx.space.id).catch((e: unknown) => onError(e, 'raising the ready to push card'));
        return { done: false, waiting: true, next: NO_CHECKS_NOTE };
      }
      const open = (once && otherOpen) || openRequirement(requirements);
      if (open)
        return { done: false, next: `${open.label}: ${open.reason}`, waiting: open.status === 'waiting' };
      if (openPr(ctx.space.id)) return { done: true, next: 'The draft PR is open.' };
      if (!ctx.settings['prs.openDraft'])
        return {
          done: false,
          waiting: true,
          next: 'Requirements passed. Open the draft PR when you are ready.',
        };
      workflows.raiseCard(ctx.space.id, 'open_pr', {
        title: 'Open a draft PR?',
        body: `Pushes ${ctx.space.branch} after the checks and opens it as a draft. Marking it ready stays yours.`,
        options: [{ label: 'Open draft PR' }, { label: 'Not yet' }],
      });
      return { done: false, waiting: true, next: 'Requirements passed. Open the draft PR.' };
    },
  });

  workflows.registerPhase('confirm', {
    async step(ctx) {
      return ciStep(ctx);
    },
  });

  async function ciStep(ctx: WorkflowContext): Promise<{ done: boolean; next: string; waiting?: boolean }> {
    let pr = openPr(ctx.space.id);
    if (!pr) {
      const last = current(ctx.space);
      if (last?.state === 'merged') return { done: true, next: 'Merged.' };
      return { done: false, waiting: true, next: 'Open the draft PR first.' };
    }
    // Requirements stay open and are never waived; the CI wait just doesn't poll without a good link.
    if (deps.travel?.offline())
      return { done: false, waiting: true, next: "Offline: CI is read again when you're back online." };
    if (deps.travel?.lowBandwidth())
      return {
        done: false,
        waiting: true,
        next: "Low-bandwidth mode: CI isn't waited on. It's read again when you turn the mode off.",
      };
    const d0 = dataOf(pr);
    if (!d0.polledAt || now() - d0.polledAt > POLL_MS) {
      await refresh(ctx.space.id).catch((e: unknown) => onError(e, 'reading the PR'));
      pr = openPr(ctx.space.id) ?? pr;
    }
    const d = dataOf(pr);
    const checks = d.checks ?? { state: 'none', items: [] };
    if (checks.state === 'passing') return { done: true, next: 'CI passed.' };
    if (checks.state === 'none' && d.polledAt) return { done: true, next: 'This repo runs no CI on the PR.' };
    const waitMs = ctx.settings['prs.ciWaitMinutes'] * 60_000;
    const since = d.ciSha === pr.headSha && d.ciSince ? d.ciSince : pr.updatedAt;
    if (checks.state === 'pending') {
      if (now() - since > waitMs)
        return {
          done: false,
          waiting: true,
          next: `CI hasn't finished after ${ctx.settings['prs.ciWaitMinutes']} minutes. It keeps being checked.`,
        };
      return { done: false, next: 'Waiting for CI.' };
    }
    const failing = checks.items.filter((c) => c.state === 'failing');
    const real = failing.filter((c) => !c.failure);
    if (!real.length) {
      const budget = failing.some((c) => c.failure === 'budget');
      return {
        done: false,
        waiting: budget,
        next: budget
          ? "CI didn't run: the CI minutes or spending limit ran out. Retrying every 30 minutes."
          : 'Rerunning checks that failed to start.',
      };
    }
    const key = `ci:${pr.headSha}`;
    if (deps.conversing(ctx.space.id) && (ctx.data.fixes[key] ?? 0) < MAX_FIXES && !ctx.busy) {
      workflows.patch(ctx.space.id, (x) => {
        x.fixes[key] = (x.fixes[key] ?? 0) + 1;
      });
      await deps.send(
        ctx.space.id,
        `Strukt: CI failed on PR #${pr.number}: ${real.map((c) => `${c.name}${c.url ? ` (${c.url})` : ''}`).join(', ')}. ${hasChecks(ctx.space) ? 'Find the cause, fix it and commit; Strukt runs the checks and pushes.' : 'Find the cause, fix it and commit. This project has no checks, so the user pushes it. Tell them it is ready to push.'}`,
      );
      return { done: false, next: `CI failed: ${real.map((c) => c.name).join(', ')}. Sent to the AI.` };
    }
    return { done: false, waiting: true, next: `CI failed: ${real.map((c) => c.name).join(', ')}.` };
  }

  /**
   * Content in the environment's CMS workspace waits to be published before QA: a to-do lists
   * it (once per commit). Publishing is yours; Strukt never publishes (D14.6).
   */
  async function cmsPublishTodo(space: Space, sha: string | undefined): Promise<void> {
    const env = space.environmentId ? deps.environments.get(space.environmentId) : undefined;
    const workspace = env?.cmsWorkspace;
    const cms = deps.providers.all('cms').find((c) => c.capabilities.has('publishTodo') && c.publishTodo);
    if (!workspace || !cms || !sha || workflows.data(space.id).cmsTodoSha === sha) return;
    const items = await cms.publishTodo!(workspace);
    workflows.patch(space.id, (d) => {
      d.cmsTodoSha = sha;
    });
    if (!items.length) return;
    workflows.raiseCard(space.id, 'cms_publish', {
      kind: 'todo',
      title: `Publish ${items.length} CMS change${items.length === 1 ? '' : 's'} before QA`,
      body: `${cms.displayName}, workspace ${workspace}:\n${items.map((i) => `- ${i.name}${i.url ? ` (${i.url})` : ''}`).join('\n')}`,
      options: [],
    });
  }

  workflows.registerPhase('wrap_up', {
    async step(ctx, requirements) {
      await cmsPublishTodo(ctx.space, ctx.git?.head).catch((e: unknown) => onError(e, 'reading the CMS'));
      const g = requirements.find((x) => x.requirement === 'wrap_up_note');
      if (g?.status === 'waiting' && trackerFor(ctx.space) && openPr(ctx.space.id))
        workflows.raiseCard(ctx.space.id, 'wrap_up', {
          title: `Post the wrap-up note on ${ctx.space.ticket?.key ?? 'the ticket'}?`,
          body: wrapUpText(ctx.space, openPr(ctx.space.id)!),
          options: [{ label: 'Post comment' }, { label: 'Not now' }],
        });
      const open = openRequirement(requirements);
      if (open)
        return { done: false, next: `${open.label}: ${open.reason}`, waiting: open.status === 'waiting' };
      // Handed off: the space waits for review. Marking ready and merging are yours.
      if (ctx.space.status !== 'in_review' && ctx.space.status !== 'done') {
        spaces.setStatus(ctx.space.id, 'in_review', 'handed_off');
        if (ctx.space.runMode === 'fast') fastDoneCard(ctx.space);
      }
      return { done: true, next: 'Handed off.' };
    },
  });

  return {
    draft: (input: z.input<typeof PrSpaceInput>) => draft(PrSpaceInput.parse(input).spaceId),
    /** Yours: from the dialog, the CLI or a card you answered. */
    open: (input: z.input<typeof OpenPrInput>) => open(input, false, 'you'),
    /** An agent's open_draft_pr: asks you with a card, then opens a draft. */
    agentOpenDraft: async (
      spaceId: string,
      input: { title: string; body: string; base?: string },
    ): Promise<{ text: string; isError?: true }> => {
      try {
        return await agentOpenDraft(spaceId, input);
      } catch (e) {
        return { text: e instanceof Error ? e.message : String(e), isError: true };
      }
    },
    update: (input: z.input<typeof UpdatePrInput>) => update(input, false, 'you'),
    squash,
    view: (input: z.input<typeof PrSpaceInput>) => view(PrSpaceInput.parse(input).spaceId),
    refresh: (input: z.input<typeof PrSpaceInput>) => refresh(PrSpaceInput.parse(input).spaceId),
    updateBranch: (input: z.input<typeof PrSpaceInput>) =>
      updateBranch(PrSpaceInput.parse(input).spaceId, undefined, false, 'you'),
    retarget: (input: z.input<typeof PrSpaceInput>) =>
      retarget(PrSpaceInput.parse(input).spaceId, false, 'you'),
    /**
     * Why an agent can't push or open this space's PR (its project has no checks), or null when
     * it can ask for one. Refusing raises the Ready to push card, so you hear about it.
     */
    /** The CI state of the space's open PR as last polled, or null with no open PR. */
    /**
     * This iteration's PR in a few words (draft, review decision, checks, merged or closed), as last
     * polled, or null before the space has one.
     */
    summaryOf(space: Pick<Space, 'id' | 'iteration'>): PrSummary | null {
      const pr = prOf(space.id);
      if (!pr || (pr.state !== 'open' && roundOf(pr) < space.iteration)) return null;
      return summarize(pr);
    },
    ciOf(spaceId: string): PrStatus['checks']['state'] | null {
      const pr = openPr(spaceId);
      if (!pr) return null;
      return ((pr.data as PrData).checks?.state ?? 'none') as PrStatus['checks']['state'];
    },
    agentRefusal(spaceId: string): string | null {
      const space = spaces.get(spaceId);
      if (hasChecks(space)) return null;
      void readyToPush(spaceId).catch((e: unknown) => onError(e, 'raising the ready to push card'));
      return NO_CHECKS_REFUSAL;
    },
    rerequestReview: (input: z.input<typeof PrSpaceInput>) =>
      rerequestReview(PrSpaceInput.parse(input).spaceId),
    markReady: (input: z.input<typeof PrSpaceInput>) => markReady(PrSpaceInput.parse(input).spaceId),
    /** The CI wait of the Verify phase, for verification to run beside it (D14). */
    ciStep,
    /** Sends an issue of the open PR to the agent (the watch cards' Send to the AI). */
    sendIssue: (input: {
      spaceId: string;
      kind: 'checks' | 'conflicts' | 'changes_requested' | 'comments';
    }) => sendIssue(input.spaceId, input.kind),
    /** Reads every open PR (the housekeeping job). The watch setting decides what you hear about. */
    async watchAll(): Promise<number> {
      const open = db.select().from(pullRequests).where(eq(pullRequests.state, 'open')).all();
      for (const pr of open)
        await refresh(pr.spaceId).catch((e: unknown) => onError(e, `watching PR #${pr.number}`));
      return open.length;
    },
    prOf,
    /** Every PR of the space, newest first. */
    history: (input: z.input<typeof PrSpaceInput>) => history(PrSpaceInput.parse(input).spaceId),
    newIteration,
  };
}
export type PrsService = ReturnType<typeof createPrs>;
