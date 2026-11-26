/**
 * Code Review (D11): PRs waiting for your review on every connected code host.
 *
 * - **Sync** (D11.1): each code host's review requests every 5 minutes, matched to projects by
 *   repo (and app folder in a monorepo), plus PRs you add by link. Hidden PRs stay hidden.
 * - **Checkouts** (D11.2): a detached worktree at the PR's head, from your clone of the repo
 *   (or Strukt's own clone when you have none). Its processes carry the review's id as the space
 *   marker, so the governor counts them. Removed when you hide the PR or it closes.
 * - **AI review and pre-review** (D11.3): a read-only session writes a report (verdict, what
 *   holds up, F-numbered findings, nits, what was verified) that starts an editable draft.
 * - **Files, threads, chat** (D11.4, D11.5): the diff file by file, the host's comment threads,
 *   your new line comments, and a read-only review chat.
 * - **Post** (D11.6): approve, request changes or comment, with line comments, from your
 *   account. Only from your confirmed click; Strukt never approves or merges by itself.
 */
import { reviewAddition } from '../settings';
import {
  and,
  asc,
  codeReviewMessages,
  codeReviewReports,
  codeReviews,
  desc,
  eq,
  type CodeReviewMessageRow,
  type CodeReviewReportRow,
  type CodeReviewRow,
  type Database,
  type DraftComment,
  type ReviewCheckout,
  type ReviewDraft,
  type ReviewQuote,
} from '@strukt/db';
import { boundedDiff, git, type BoundedDiff } from '@strukt/git';
import { costOf, offlineError } from '@strukt/providers';
import type {
  AgentProvider,
  AgentSession,
  AgentEvent,
  CallRecorder,
  CodeHostProvider,
  ImageUpload,
  Notification,
  PrStatus,
  ProviderRegistry,
  RepoRef,
  ReviewRequest,
  TokenUsage,
} from '@strukt/providers';
import { isStruktError, newId, StruktError } from '@strukt/shared';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { completeTracked } from '../activity/small';
import type { AgentRuntime, SessionTarget } from '../ai/runtime';
import type { IntegrationsService } from '../integrations';
import type { ProjectsService, ProjectSummary } from '../projects';
import type { SettingsService } from '../settings';
import type { OutboxItem, OutboxService } from '../travel/outbox';
import {
  draftFrom,
  parsePreReview,
  parseReport,
  PRE_REVIEW_SYSTEM,
  reportInstructions,
  verdictLabel,
  type Verdict,
} from './report';

/** How often review requests are read from each code host. */
export const REVIEW_POLL_MS = 4 * 60_000;
/** A PR you posted a review on stays in the list this long after it left the host's list. */
const POSTED_KEEP_MS = 7 * 86_400_000;
const MAX_DIFF = 150_000;
const MAX_PRE_DIFF = 60_000;
const MAX_IMAGE = 10 * 1024 * 1024;

/** What a bounded diff left out, for the AI: so it knows to read those files itself. */
export function diffNotes(d: BoundedDiff): string {
  const notes: string[] = [];
  if (d.leftOut.length) {
    notes.push('Not in this diff (binary or too big; read them in the checkout if they matter):');
    for (const f of d.leftOut.slice(0, 100))
      notes.push(
        `- ${f.path}: ${f.why === 'binary' ? 'binary' : `+${f.added} −${f.deleted} lines`}${f.bytes !== null ? `, ${Math.ceil(f.bytes / 1024)} KB` : ''}`,
      );
    if (d.leftOut.length > 100) notes.push(`- and ${d.leftOut.length - 100} more`);
  }
  if (d.cut.length)
    notes.push(
      `… The diff goes on: ${d.cut.length} more file${d.cut.length === 1 ? '' : 's'} (${d.cut.slice(0, 20).join(', ')}${d.cut.length > 20 ? ', …' : ''}). Read the files for the rest.`,
    );
  return notes.length ? `\n${notes.join('\n')}\n` : '';
}

const Id = z.string().min(1).max(64);
const VERDICTS = ['approve', 'request_changes', 'comment'] as const;
const FilePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (p) => !p.startsWith('/') && !p.split('/').includes('..') && !p.includes('\0'),
    'Not a file in the PR.',
  );

export const CodeReviewIdInput = z.object({ codeReviewId: Id }).strict();
export const ListCodeReviewsInput = z.object({ hidden: z.boolean().optional() }).default({});
export const SyncReviewsInput = z.object({ provider: z.string().min(1).max(64).optional() }).default({});
export const AddByLinkInput = z.object({ url: z.string().trim().min(8).max(2000) }).strict();
export const ReviewFileInput = z.object({ codeReviewId: Id, path: FilePath }).strict();
export const MarkViewedInput = z.object({ codeReviewId: Id, path: FilePath, viewed: z.boolean() }).strict();
export const SaveDraftInput = z
  .object({ codeReviewId: Id, event: z.enum(VERDICTS).optional(), body: z.string().max(60_000).optional() })
  .strict();
export const AddDraftCommentInput = z
  .object({
    codeReviewId: Id,
    path: FilePath,
    line: z.number().int().min(1).max(10_000_000),
    side: z.enum(['old', 'new']).default('new'),
    body: z.string().trim().min(1).max(20_000),
  })
  .strict();
export const UpdateDraftCommentInput = z
  .object({
    codeReviewId: Id,
    commentId: Id,
    body: z.string().trim().min(1).max(20_000).optional(),
    include: z.boolean().optional(),
  })
  .strict();
export const DraftCommentIdInput = z.object({ codeReviewId: Id, commentId: Id }).strict();
export const AskReviewInput = z
  .object({
    codeReviewId: Id,
    text: z.string().trim().min(1).max(20_000),
    quote: z
      .object({
        path: FilePath,
        from: z.number().int().min(0).max(10_000_000),
        to: z.number().int().min(0).max(10_000_000),
        text: z.string().max(40_000),
      })
      .strict()
      .optional(),
    /** Send even though memory is critical (the governor's layer 7). */
    anyway: z.boolean().optional(),
  })
  .strict();
export const AllowTestsInput = z.object({ codeReviewId: Id, allow: z.boolean() }).strict();
export const PostReviewInput = z
  .object({
    codeReviewId: Id,
    event: z.enum(VERDICTS),
    /** The window shows what will be posted and you confirm it; nothing posts without this. */
    confirmed: z.literal(true),
  })
  .strict();
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const AttachImageInput = z
  .object({
    codeReviewId: Id,
    name: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^/\\\0]+$/),
    contentType: z.enum(IMAGE_TYPES),
    /** The image, base64. */
    data: z
      .string()
      .min(4)
      .max(Math.ceil(MAX_IMAGE / 3) * 4 + 4),
  })
  .strict();

export type ReviewTone = 'ok' | 'warn' | 'bad' | 'none';

/** One PR in the Code Review list. */
export interface CodeReviewSummary {
  id: string;
  provider: string;
  hostName: string;
  repo: string;
  number: number;
  url: string;
  title: string;
  author: string;
  isDraft: boolean;
  state: CodeReviewRow['state'];
  head: string;
  base: string;
  headSha: string;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  checks: string;
  projectId: string | null;
  source: CodeReviewRow['source'];
  requested: boolean;
  hidden: boolean;
  /** The PR's last change on the host. */
  updatedAt: number | null;
  /** What the row's pill says: your posted review, else the AI's verdict, else "Not reviewed". */
  verdict: { label: string; tone: ReviewTone; from: 'posted' | 'full' | 'pre' | null };
  reviewing: boolean;
  checkoutState: CodeReviewRow['checkoutState'];
}

export interface ReportView extends Omit<CodeReviewReportRow, 'codeReviewId'> {
  label: string;
  tone: ReviewTone;
}

export interface CodeReviewDetail extends CodeReviewSummary {
  checkout: {
    state: CodeReviewRow['checkoutState'];
    path: string | null;
    bytes: number | null;
    sha: string | null;
    /** The PR moved on since the checkout was made. */
    stale: boolean;
    error: string | null;
  };
  report: ReportView | null;
  preReview: ReportView | null;
  draft: ReviewDraft | null;
  posted: CodeReviewRow['posted'];
  allowTests: boolean;
  /** Whether you may allow tests at all (Settings › Code Review). */
  testsAllowed: boolean;
  can: { post: boolean; images: boolean; threads: boolean };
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

export interface ReviewThread {
  id: string;
  path: string;
  line: number | null;
  side: 'old' | 'new';
  comments: ThreadComment[];
}

export interface HostSync {
  provider: string;
  displayName: string;
  syncedAt: number | null;
  error: string | null;
  count: number;
  on: boolean;
}

export interface CodeReviewDeps {
  database: Database;
  providers: ProviderRegistry;
  integrations: IntegrationsService;
  projects: ProjectsService;
  settings: SettingsService;
  runtime: AgentRuntime;
  /** Where checkouts go when the setting is empty (the daemon's `<data>/reviews`). Without one, none. */
  checkoutRoot?: string;
  /** Whether memory has room for a pre-review now (the governor's level). Always yes without one. */
  canPreReview?: () => boolean;
  /** Size of a folder in bytes (tests pass their own). */
  measure?: (folder: string) => Promise<number | null>;
  calls?: CallRecorder;
  /** The governor's layer 7 for the review chat: warn, hold for Send anyway, or refuse. */
  chatHold?: (anyway: boolean) => { send: true; warning?: string } | { send: false; held: string };
  /** Sends a notification; gated by `notifications.enabled` (core's notifier). None without one. */
  notify?: (notification: Notification) => Promise<unknown>;
  /** Offline, a post waits here for your Send (D16.3). Without one, it fails like any call. */
  outbox?: OutboxService;
  offline?: () => boolean;
  now?: () => number;
  onError?: (error: unknown, context: string) => void;
}

/** `du -sk`: the folder's size on disk. */
const duBytes = (folder: string): Promise<number | null> =>
  new Promise((resolve) => {
    execFile('du', ['-sk', folder], { timeout: 60_000 }, (error, stdout) => {
      const kb = Number(String(stdout).split('\t')[0]);
      resolve(error || !Number.isFinite(kb) ? null : kb * 1024);
    });
  });

const slugOf = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createCodeReview(deps: CodeReviewDeps) {
  const { database } = deps;
  const { db, events } = database;
  const now = deps.now ?? Date.now;
  const onError = deps.onError ?? (() => {});
  const measure = deps.measure ?? duBytes;
  const jobs = new Set<Promise<unknown>>();
  const hostState = new Map<string, { syncedAt: number | null; error: string | null; count: number }>();
  const preparing = new Map<string, Promise<CodeReviewRow>>();
  let preRunning: string | null = null;
  let syncing: Promise<unknown> | null = null;
  const chats = new Map<
    string,
    {
      session: AgentSession;
      events: AsyncIterator<AgentEvent>;
      purpose: 'review' | 'review_tests';
      provider: AgentProvider;
      model: string;
    }
  >();
  const answering = new Set<string>();

  // Work left running by a daemon that stopped didn't finish.
  db.update(codeReviewReports)
    .set({ status: 'error', error: 'Strukt stopped during the review.', endedAt: now() })
    .where(eq(codeReviewReports.status, 'running'))
    .run();
  db.update(codeReviews)
    .set({ checkoutState: 'failed', checkoutError: 'Strukt stopped while checking out.' })
    .where(eq(codeReviews.checkoutState, 'preparing'))
    .run();

  const track = <T>(p: Promise<T>): Promise<T> => {
    jobs.add(p);
    void p.finally(() => jobs.delete(p)).catch(() => {});
    return p;
  };

  // Rows and hosts ----------------------------------------------------------------------------

  function row(id: string): CodeReviewRow {
    const r = db.select().from(codeReviews).where(eq(codeReviews.id, id)).get();
    if (!r) throw new StruktError('NOT_FOUND', 'That PR is no longer in Code Review.');
    return r;
  }
  function patch(id: string, values: Partial<CodeReviewRow>): CodeReviewRow {
    db.update(codeReviews)
      .set({ ...values, updatedAt: now() })
      .where(eq(codeReviews.id, id))
      .run();
    return row(id);
  }
  const byPr = (provider: string, repo: RepoRef, number: number) =>
    db
      .select()
      .from(codeReviews)
      .where(
        and(
          eq(codeReviews.provider, provider),
          eq(codeReviews.owner, repo.owner),
          eq(codeReviews.name, repo.name),
          eq(codeReviews.number, number),
        ),
      )
      .get();
  const refOf = (r: CodeReviewRow): RepoRef => ({ host: r.provider, owner: r.owner, name: r.name });

  function hostOf(r: Pick<CodeReviewRow, 'provider'>): CodeHostProvider {
    const host = deps.providers.find('code_host', r.provider);
    if (!host)
      throw new StruktError(
        'CONFLICT',
        `${r.provider} isn't connected. Connect it in Settings › Connections.`,
      );
    return host;
  }
  const hostName = (id: string) => deps.providers.manifest('code_host', id)?.displayName ?? id;

  /** Connected code hosts that list review requests, and whether you turned sync on for each. */
  function reviewHosts(): { id: string; on: boolean }[] {
    const s = deps.settings.get();
    return deps.integrations
      .connected('code_host')
      .filter((id) => deps.providers.find('code_host', id)?.capabilities.has('reviewRequests'))
      .map((id) => ({ id, on: s['review.sync'] && !s['review.syncOff'].includes(id) }));
  }

  function reports(id: string, kind?: 'full' | 'pre'): CodeReviewReportRow[] {
    return db
      .select()
      .from(codeReviewReports)
      .where(
        kind
          ? and(eq(codeReviewReports.codeReviewId, id), eq(codeReviewReports.kind, kind))
          : eq(codeReviewReports.codeReviewId, id),
      )
      .orderBy(desc(codeReviewReports.startedAt), desc(codeReviewReports.id))
      .all();
  }

  function reportView(r: CodeReviewReportRow | undefined): ReportView | null {
    if (!r) return null;
    const { codeReviewId: _id, ...rest } = r;
    const label =
      r.status === 'running'
        ? 'Reviewing'
        : r.status === 'error'
          ? 'Review failed'
          : verdictLabel(r.kind, r.verdict, r.findings.length);
    return { ...rest, label, tone: r.status === 'done' ? toneOf(r.verdict, r.kind) : 'none' };
  }

  function toneOf(verdict: Verdict | null, kind: 'full' | 'pre' | 'posted'): ReviewTone {
    if (!verdict) return 'none';
    if (verdict === 'approve') return 'ok';
    if (verdict === 'request_changes') return 'warn';
    return kind === 'posted' ? 'none' : 'warn';
  }

  /** Whether a PR shows in the list (open, and waiting for you, added by you, or just reviewed). */
  function listed(r: CodeReviewRow): boolean {
    if (r.state !== 'open') return false;
    return r.requested || r.source === 'link' || Boolean(r.posted && now() - r.posted.at < POSTED_KEEP_MS);
  }

  function summary(r: CodeReviewRow): CodeReviewSummary {
    const full = reports(r.id, 'full')[0];
    const pre = reports(r.id, 'pre')[0];
    const done = [full, pre].find((x) => x?.status === 'done');
    const verdict: CodeReviewSummary['verdict'] = r.posted
      ? {
          label:
            r.posted.event === 'approve'
              ? 'Approved'
              : r.posted.event === 'request_changes'
                ? 'Changes requested'
                : 'Commented',
          tone: toneOf(r.posted.event, 'posted'),
          from: 'posted',
        }
      : done
        ? {
            label: verdictLabel(done.kind, done.verdict, done.findings.length),
            tone: toneOf(done.verdict, done.kind),
            from: done.kind,
          }
        : { label: 'Not reviewed', tone: 'none', from: null };
    return {
      id: r.id,
      provider: r.provider,
      hostName: hostName(r.provider),
      repo: `${r.owner}/${r.name}`,
      number: r.number,
      url: r.url,
      title: r.title,
      author: r.author,
      isDraft: r.isDraft,
      state: r.state,
      head: r.head,
      base: r.base,
      headSha: r.headSha,
      additions: r.additions,
      deletions: r.deletions,
      changedFiles: r.changedFiles,
      checks: r.checks,
      projectId: r.projectId,
      source: r.source,
      requested: r.requested,
      hidden: r.hidden,
      updatedAt: r.prUpdatedAt,
      verdict,
      reviewing: full?.status === 'running' || pre?.status === 'running',
      checkoutState: r.checkoutState,
    };
  }

  function detail(r: CodeReviewRow): CodeReviewDetail {
    const host = deps.providers.find('code_host', r.provider);
    return {
      ...summary(r),
      checkout: {
        state: r.checkoutState,
        path: r.checkout?.path ?? null,
        bytes: r.checkout?.bytes ?? null,
        sha: r.checkout?.sha ?? null,
        stale: Boolean(r.checkout && r.headSha && r.checkout.sha !== r.headSha),
        error: r.checkoutError,
      },
      report: reportView(reports(r.id, 'full')[0]),
      preReview: reportView(reports(r.id, 'pre')[0]),
      draft: r.reviewDraft,
      posted: r.posted,
      allowTests: r.allowTests && deps.settings.get()['review.runTests'] !== 'never',
      testsAllowed: deps.settings.get()['review.runTests'] !== 'never',
      can: {
        post: Boolean(host?.postReview && host.capabilities.has('postReview')),
        images: Boolean(host?.uploadImage && host.capabilities.has('uploadImage')),
        threads: Boolean(host?.listPrComments),
      },
    };
  }

  // D11.1 Sync --------------------------------------------------------------------------------

  /**
   * The project a PR belongs to: the one project on its repo, or in a monorepo the app whose
   * folder holds every changed file, else the repo's root project.
   */
  function matchProject(provider: string, repo: RepoRef, files?: readonly string[]): string | null {
    const candidates = deps.projects.list().filter((p) => {
      const found = deps.providers.codeHostFor(p.remoteUrl);
      return (
        found?.provider === provider && same(found.repo.owner, repo.owner) && same(found.repo.name, repo.name)
      );
    });
    if (candidates.length <= 1) return candidates[0]?.id ?? null;
    const isRoot = (p: ProjectSummary) => !p.appPath || p.appPath === '.';
    if (files?.length) {
      const apps = candidates.filter(
        (p) => !isRoot(p) && files.every((f) => f === p.appPath || f.startsWith(`${p.appPath}/`)),
      );
      if (apps.length) return apps.sort((a, b) => b.appPath.length - a.appPath.length)[0]!.id;
    }
    return (candidates.find(isRoot) ?? candidates[0]!).id;
  }

  const fromStatus = (s: PrStatus): Partial<CodeReviewRow> => ({
    title: s.title,
    url: s.url,
    isDraft: s.draft,
    state: s.state,
    head: s.head,
    base: s.base,
    checks: s.checks.state,
    ...(s.headSha ? { headSha: s.headSha } : {}),
    ...(s.author ? { author: s.author } : {}),
    ...(s.additions !== undefined ? { additions: s.additions } : {}),
    ...(s.deletions !== undefined ? { deletions: s.deletions } : {}),
    ...(s.changedFiles !== undefined ? { changedFiles: s.changedFiles } : {}),
  });

  /** Adds or refreshes one PR from a host's list; reads its details again when it changed. */
  async function upsert(
    provider: string,
    host: CodeHostProvider,
    req: Pick<ReviewRequest, 'repo' | 'number' | 'url' | 'title' | 'author' | 'draft' | 'updatedAt'> &
      Partial<ReviewRequest>,
    source: 'requested' | 'link',
  ): Promise<CodeReviewRow> {
    const repo = { ...req.repo, host: provider };
    const prev = byPr(provider, repo, req.number);
    const updatedAt = req.updatedAt.getTime();
    const changed = !prev || !prev.headSha || (prev.prUpdatedAt ?? 0) < updatedAt;
    let status: PrStatus | null = null;
    if (changed) status = await host.prStatus(repo, req.number).catch(() => null);
    const values: Partial<CodeReviewRow> = {
      url: req.url,
      title: req.title,
      author: req.author,
      isDraft: req.draft,
      ...(req.head ? { head: req.head } : {}),
      ...(req.base ? { base: req.base } : {}),
      ...(req.additions !== undefined ? { additions: req.additions } : {}),
      ...(req.deletions !== undefined ? { deletions: req.deletions } : {}),
      ...(status ? fromStatus(status) : {}),
      requested: source === 'requested' ? true : (prev?.requested ?? false),
      prUpdatedAt: updatedAt,
      syncedAt: now(),
    };
    if (prev) {
      return patch(prev.id, { ...values, projectId: prev.projectId ?? matchProject(provider, repo) });
    }
    const id = newId('crv');
    db.insert(codeReviews)
      .values({
        id,
        provider,
        owner: repo.owner,
        name: repo.name,
        number: req.number,
        url: req.url,
        title: req.title,
        source,
        projectId: matchProject(provider, repo),
        ...values,
      } as typeof codeReviews.$inferInsert)
      .run();
    events.append({
      type: 'code_review.added',
      subjectType: 'code_review',
      subjectId: id,
      data: { provider, repo: `${repo.owner}/${repo.name}`, number: req.number, source },
    });
    return row(id);
  }

  async function syncHost(
    provider: string,
  ): Promise<{ provider: string; ok: boolean; count?: number; error?: string }> {
    const host = deps.providers.get('code_host', provider);
    try {
      const list = await host.listReviewRequests();
      const seen = new Set<string>();
      for (const req of list) {
        if (req.repo.host !== provider) continue;
        seen.add((await upsert(provider, host, req, 'requested')).id);
      }
      // No longer waiting for you: reviewed, the request was removed, or the PR closed.
      const gone = db
        .select()
        .from(codeReviews)
        .where(and(eq(codeReviews.provider, provider), eq(codeReviews.requested, true)))
        .all()
        .filter((r) => !seen.has(r.id));
      for (const r of gone) {
        patch(r.id, { requested: false });
        const s = await host.prStatus(refOf(r), r.number).catch(() => null);
        if (s) patch(r.id, fromStatus(s));
      }
      hostState.set(provider, { syncedAt: now(), error: null, count: list.length });
      return { provider, ok: true, count: list.length };
    } catch (error) {
      const text = message(error);
      hostState.set(provider, { ...(hostState.get(provider) ?? { syncedAt: null, count: 0 }), error: text });
      if (isStruktError(error) && error.code === 'UNAUTHORIZED')
        deps.integrations.markNeedsLogin(provider, text);
      return { provider, ok: false, error: text };
    }
  }

  async function sync(input: z.input<typeof SyncReviewsInput> = {}, fresh = false) {
    const { provider } = SyncReviewsInput.parse(input);
    if (syncing) await syncing.catch(() => {});
    const hosts = reviewHosts();
    if (provider && !hosts.some((h) => h.id === provider))
      throw new StruktError('NOT_FOUND', `${provider} isn't connected, or can't list review requests.`);
    const targets = hosts.filter((h) => (provider ? h.id === provider : fresh || h.on)).map((h) => h.id);
    const run = (async () => {
      const results = [];
      for (const id of targets) results.push(await syncHost(id));
      await cleanup();
      return results;
    })();
    syncing = run;
    try {
      return await run;
    } finally {
      if (syncing === run) syncing = null;
    }
  }

  async function addByLink(input: z.input<typeof AddByLinkInput>): Promise<CodeReviewDetail> {
    const { url } = AddByLinkInput.parse(input);
    for (const id of deps.integrations.connected('code_host')) {
      const host = deps.providers.find('code_host', id);
      const found = host?.parsePrUrl?.(url);
      if (!host || !found) continue;
      const repo = { ...found.repo, host: id };
      const status = await host.prStatus(repo, found.number);
      if (status.state !== 'open')
        throw new StruktError(
          'CONFLICT',
          `#${found.number} is ${status.state}; only open PRs can be reviewed.`,
        );
      const prev = byPr(id, repo, found.number);
      const r = await upsert(
        id,
        host,
        {
          repo,
          number: found.number,
          url: status.url,
          title: status.title,
          author: status.author ?? prev?.author ?? '',
          draft: status.draft,
          updatedAt: new Date(now()),
        },
        prev?.source === 'requested' && prev.requested ? 'requested' : 'link',
      );
      return detail(patch(r.id, { hidden: false, ...fromStatus(status) }));
    }
    throw new StruktError(
      'INVALID_INPUT',
      "That isn't a pull request link on a connected code host. Connect it in Settings › Connections.",
    );
  }

  // D11.2 Checkouts ---------------------------------------------------------------------------

  function checkoutRoot(): string {
    const set = deps.settings.get()['review.checkoutRoot'];
    const root = set || deps.checkoutRoot;
    if (!root)
      throw new StruktError(
        'UNAVAILABLE',
        'PR checkouts are made by the Strukt engine. Open the app or the CLI.',
      );
    return root;
  }

  const localRef = (id: string) => `refs/strukt/reviews/${id}`;

  /** Makes or updates the PR's checkout at its current head. Resolves when it is ready or failed. */
  function prepare(id: string): Promise<CodeReviewRow> {
    const running = preparing.get(id);
    if (running) return running;
    const start = row(id);
    if (start.state !== 'open') throw new StruktError('CONFLICT', `#${start.number} is ${start.state}.`);
    const root = checkoutRoot();
    patch(id, { checkoutState: 'preparing', checkoutError: null });
    const job = (async () => {
      try {
        const r = row(id);
        const host = hostOf(r);
        const repo = refOf(r);
        const status = await host.prStatus(repo, r.number).catch(() => null);
        if (status) patch(id, fromStatus(status));
        const base = status?.base ?? r.base;
        const head = status?.head ?? r.head;
        const project = r.projectId ? deps.projects.list().find((p) => p.id === r.projectId) : undefined;
        let clone: string;
        let remote: string;
        if (project && existsSync(project.repoPath) && project.remoteUrl) {
          clone = project.repoPath;
          remote = project.remoteUrl;
        } else {
          const info = await host.repoInfo(repo);
          if (!info.cloneUrl)
            throw new StruktError('CONFLICT', `Add the ${r.name} repo as a project to check out its PRs.`);
          remote = info.cloneUrl;
          clone = path.join(root, 'clones', slugOf(`${r.provider}-${r.owner}-${r.name}`));
          if (!existsSync(clone)) {
            await mkdir(path.dirname(clone), { recursive: true });
            await git(['clone', '--bare', '--no-tags', '--quiet', '--', remote, clone], {
              cwd: path.dirname(clone),
              timeoutMs: 900_000,
            });
          }
        }
        const headRef = host.prHeadRef?.(r.number) ?? `refs/heads/${head}`;
        const ref = localRef(id);
        await git(
          ['fetch', '--no-tags', '--quiet', remote, `+${headRef}:${ref}`, `+refs/heads/${base}:${ref}-base`],
          {
            cwd: clone,
            timeoutMs: 900_000,
          },
        );
        const sha = (await git(['rev-parse', '--verify', `${ref}^{commit}`], { cwd: clone })).trim();
        const mergeBase = (await git(['merge-base', `${ref}-base`, ref], { cwd: clone })).trim();
        const folder =
          r.checkout?.path ?? path.join(root, slugOf(`${r.provider}-${r.owner}-${r.name}-${r.number}`));
        if (r.checkout && existsSync(folder)) {
          await git(['checkout', '--quiet', '--detach', '--force', sha], { cwd: folder });
        } else {
          await mkdir(root, { recursive: true });
          await rm(folder, { recursive: true, force: true });
          await git(['worktree', 'prune'], { cwd: clone }).catch(() => '');
          await git(['worktree', 'add', '--detach', '--quiet', '--', folder, sha], { cwd: clone });
        }
        const checkout: ReviewCheckout = {
          path: folder,
          clone,
          sha,
          mergeBase,
          bytes: await measure(folder).catch(() => null),
          at: now(),
        };
        // A monorepo PR belongs to the app whose folder holds its files.
        const files = (
          await git(['diff', '--name-only', '-z', '--no-renames', mergeBase, sha], { cwd: folder })
        )
          .split('\0')
          .filter(Boolean);
        const projectId = matchProject(r.provider, repo, files) ?? r.projectId;
        events.append({
          type: 'code_review.checked_out',
          subjectType: 'code_review',
          subjectId: id,
          data: { sha, bytes: checkout.bytes },
        });
        return patch(id, { checkoutState: 'ready', checkout, checkoutError: null, headSha: sha, projectId });
      } catch (error) {
        onError(error, 'checking out a PR');
        return patch(id, { checkoutState: 'failed', checkoutError: message(error).slice(0, 2000) });
      }
    })();
    preparing.set(id, job);
    void track(job).finally(() => preparing.delete(id));
    return job;
  }

  /** The checkout, ready at the PR's head; made or updated first when needed. */
  async function readyCheckout(id: string): Promise<CodeReviewRow & { checkout: ReviewCheckout }> {
    let r = row(id);
    if (
      r.checkoutState !== 'ready' ||
      !r.checkout ||
      !existsSync(r.checkout.path) ||
      r.checkout.sha !== r.headSha
    )
      r = await prepare(id);
    if (r.checkoutState !== 'ready' || !r.checkout)
      throw new StruktError('CONFLICT', r.checkoutError ?? "The PR couldn't be checked out.");
    return r as CodeReviewRow & { checkout: ReviewCheckout };
  }

  async function removeCheckout(id: string): Promise<CodeReviewRow> {
    await preparing.get(id)?.catch(() => {});
    await closeChat(id);
    const r = row(id);
    if (r.checkout) {
      const { clone, path: folder } = r.checkout;
      if (existsSync(clone)) {
        await git(['worktree', 'remove', '--force', '--', folder], { cwd: clone }).catch(() => '');
        await git(['update-ref', '-d', localRef(id)], { cwd: clone }).catch(() => '');
        await git(['update-ref', '-d', `${localRef(id)}-base`], { cwd: clone }).catch(() => '');
      }
      await rm(folder, { recursive: true, force: true });
      if (existsSync(clone)) await git(['worktree', 'prune'], { cwd: clone }).catch(() => '');
      events.append({
        type: 'code_review.checkout_removed',
        subjectType: 'code_review',
        subjectId: id,
        data: {},
      });
    }
    return patch(id, { checkoutState: 'none', checkout: null, checkoutError: null });
  }

  /** Removes the checkouts of PRs you hid, that closed, or that left the list. */
  async function cleanup(): Promise<void> {
    const all = db.select().from(codeReviews).all();
    for (const r of all) {
      if (!r.checkout || preparing.has(r.id)) continue;
      if (r.hidden || !listed(r))
        await removeCheckout(r.id).catch((e: unknown) => onError(e, 'removing a checkout'));
    }
  }

  // D11.3 AI review and pre-review ------------------------------------------------------------

  const target = (r: CodeReviewRow & { checkout: ReviewCheckout }): SessionTarget => ({
    id: r.id,
    projectId: r.projectId ?? '',
    worktreePath: r.checkout.path,
    branch: r.head || 'HEAD',
    base: r.base,
  });

  /**
   * The PR's diff for the AI, at most `max` bytes. Binary and huge files (lockfiles, generated or
   * minified code) are left out and listed with their line counts, so one of them never fails
   * the review or crowds out the rest.
   */
  async function diffOf(r: CodeReviewRow & { checkout: ReviewCheckout }, max: number): Promise<string> {
    const d = await boundedDiff(r.checkout.path, r.checkout.mergeBase, r.checkout.sha, { maxBytes: max });
    return d.text + diffNotes(d);
  }

  async function sessionFor(
    r: CodeReviewRow & { checkout: ReviewCheckout },
    instructions: string,
    resume?: string,
  ) {
    const s = deps.settings.get(r.projectId ? { projectId: r.projectId } : {});
    const tests = r.allowTests && s['review.runTests'] !== 'never';
    // Running tests needs what a space needs; a read-only review less.
    const provider = deps.runtime.providerFor(s['ai.provider'], tests ? 'space' : 'review');
    const models = await deps.runtime.modelsOf(provider);
    // A review model you set wins; else automatic choice's review route, else the default.
    const picked = models.find((m) => m.id === s['review.model'])?.id;
    const route = picked
      ? null
      : await deps.runtime.route('review', provider, r.projectId ? { projectId: r.projectId } : {});
    const model = picked ?? route?.model ?? models.find((m) => m.default)?.id ?? models[0]?.id ?? '';
    const effort = s['review.effort'] !== 'default' ? s['review.effort'] : route?.effort;
    const purpose = tests ? ('review_tests' as const) : ('review' as const);
    const extras = deps.runtime.sessionExtras(target(r), provider, purpose);
    // Tests only run behind the guard; without one the session stays read-only.
    const readOnly = !(tests && extras.toolPermit);
    const session = provider.startSession({
      cwd: r.checkout.path,
      // The PR's author wrote this folder: none of its agent settings or hooks load.
      untrustedFolder: true,
      model,
      ...(effort ? { effort } : {}),
      readOnly,
      instructions: instructions + reviewAddition(s),
      env: { STRUKT_SPACE_ID: r.id },
      ...(resume ? { resume } : {}),
      ...extras,
    });
    return { session, provider, model, purpose };
  }

  /** What a review session's turn cost at list prices, for Activity's usage. */
  async function costOfTurn(provider: AgentProvider, usage: Record<string, TokenUsage>): Promise<number> {
    const models = await deps.runtime.modelsOf(provider).catch(() => []);
    return costOf(usage, Object.fromEntries(models.map((m) => [m.id, m.price])));
  }

  /** A review chat's or report's turn as a tracked call, so its tokens and cost count in usage. */
  async function trackedTurn(
    who: { provider: AgentProvider; model: string; name: string },
    run: () => Promise<{ answer: string; failure: string | null; usage: Record<string, TokenUsage> }>,
  ) {
    const call = (deps.calls ?? { start: () => ({ id: '', firstByte() {}, end() {} }) }).start({
      kind: 'turn',
      service: who.provider.id,
      name: who.name,
      purpose: 'review',
      spaceId: null,
      model: who.model,
    });
    try {
      const out = await run();
      call.end({
        outcome: out.failure ? 'error' : 'ok',
        usage: out.usage,
        costUsd: await costOfTurn(who.provider, out.usage),
        ...(out.failure ? { error: out.failure } : {}),
      });
      return out;
    } catch (error) {
      call.end({ outcome: 'error', error: message(error) });
      throw error;
    }
  }

  /** One turn: sends `text`, reads events until its result. */
  async function turn(
    it: AsyncIterator<AgentEvent>,
    session: AgentSession,
    text: string,
    onSession?: (id: string) => void,
  ): Promise<{
    answer: string;
    failure: string | null;
    usage: Record<string, TokenUsage>;
  }> {
    let answer = '';
    let failure: string | null = null;
    let usage = {};
    session.send({ text });
    for (;;) {
      const next = await it.next();
      if (next.done) {
        failure ??= 'The session ended early.';
        break;
      }
      const event = next.value;
      if (event.type === 'session') onSession?.(event.sessionId);
      else if (event.type === 'text') answer += (answer ? '\n' : '') + event.text;
      else if (event.type === 'error') failure = event.message;
      else if (event.type === 'result') {
        usage = event.usage;
        if (!event.ok) failure ??= event.errors?.join(' ') ?? `The session ended early (${event.reason}).`;
        break;
      }
    }
    return { answer, failure, usage };
  }

  function startReview(id: string): CodeReviewReportRow {
    const r = row(id);
    const open = reports(id, 'full').find((x) => x.status === 'running');
    if (open) return open;
    if (r.state !== 'open') throw new StruktError('CONFLICT', `#${r.number} is ${r.state}.`);
    checkoutRoot();
    const reportId = newId('crr');
    db.insert(codeReviewReports)
      .values({ id: reportId, codeReviewId: id, kind: 'full', sha: r.headSha })
      .run();
    events.append({
      type: 'code_review.review_started',
      subjectType: 'code_review',
      subjectId: id,
      data: { reportId },
    });
    void track(runReview(reportId, id)).catch((e: unknown) => onError(e, 'running a code review'));
    return db.select().from(codeReviewReports).where(eq(codeReviewReports.id, reportId)).get()!;
  }

  async function runReview(reportId: string, id: string): Promise<void> {
    let parsed: ReturnType<typeof parseReport> | null = null;
    let failure: string | null;
    let used: { provider: string; model: string } | null = null;
    try {
      const r = await readyCheckout(id);
      const diff = await diffOf(r, MAX_DIFF);
      const s = deps.settings.get(r.projectId ? { projectId: r.projectId } : {});
      const { session, provider, model } = await sessionFor(r, reportInstructions(s['review.prompt']));
      used = { provider: provider.id, model };
      try {
        const out = await trackedTurn({ provider, model, name: 'Code review' }, () =>
          turn(
            session.events[Symbol.asyncIterator](),
            session,
            [
              `Review PR #${r.number} in ${r.owner}/${r.name} by ${r.author || 'someone'}: ${r.title}.`,
              `It merges ${r.head || 'its branch'} into ${r.base}. The checkout is at its head, ${r.checkout.sha.slice(0, 7)}.`,
              '```diff',
              diff,
              '```',
            ].join('\n'),
          ),
        );
        failure = out.failure;
        if (!failure) parsed = parseReport(out.answer);
        db.update(codeReviewReports)
          .set({ sha: r.checkout.sha })
          .where(eq(codeReviewReports.id, reportId))
          .run();
      } finally {
        await session.close().catch((e: unknown) => onError(e, 'closing a review session'));
      }
    } catch (e) {
      failure = message(e);
    }
    const at = now();
    if (!parsed) {
      db.update(codeReviewReports)
        .set({
          status: 'error',
          error: failure ?? 'The review gave no report.',
          endedAt: at,
          ...(used ?? {}),
        })
        .where(eq(codeReviewReports.id, reportId))
        .run();
    } else {
      db.update(codeReviewReports)
        .set({
          status: 'done',
          verdict: parsed.verdict,
          headline: parsed.headline,
          summary: parsed.summary,
          holds: parsed.holds,
          findings: parsed.findings.map(({ comment: _c, ...f }) => ({ ...f, state: 'open' as const })),
          nits: parsed.nits,
          verified: parsed.verified,
          endedAt: at,
          ...(used ?? {}),
        })
        .where(eq(codeReviewReports.id, reportId))
        .run();
      // The draft follows the newest report until you edit it.
      if (!row(id).reviewDraft?.edited) patch(id, { reviewDraft: draftFrom(reportId, parsed, at) });
    }
    events.append({
      type: 'code_review.review_finished',
      subjectType: 'code_review',
      subjectId: id,
      data: { reportId, ok: Boolean(parsed), findings: parsed?.findings.length ?? 0 },
    });
  }

  async function preReview(id: string, auto: boolean): Promise<CodeReviewReportRow> {
    const small = deps.providers.find('small_model');
    if (!small)
      throw new StruktError('UNAVAILABLE', 'Pre-review needs Claude connected in Settings › Connections.');
    if (preRunning) throw new StruktError('CONFLICT', 'Another pre-review is running. One runs at a time.');
    preRunning = id;
    const reportId = newId('crr');
    try {
      const start = row(id);
      db.insert(codeReviewReports)
        .values({ id: reportId, codeReviewId: id, kind: 'pre', sha: start.headSha })
        .run();
      const r = await readyCheckout(id);
      const diff = await diffOf(r, MAX_PRE_DIFF);
      // One you start counts as Code Review, an automatic one as Strukt's own work.
      const out = await completeTracked(
        small,
        {
          system: PRE_REVIEW_SYSTEM,
          prompt: `PR #${r.number} in ${r.owner}/${r.name}: ${r.title}\n\n\`\`\`diff\n${diff}\n\`\`\``,
          maxTokens: 800,
        },
        deps.calls,
        { name: 'pre-review', purpose: auto ? 'strukt' : 'review' },
      );
      const p = parsePreReview(out.text);
      db.update(codeReviewReports)
        .set({
          status: 'done',
          sha: r.checkout.sha,
          verdict: p.verdict,
          headline: p.headline,
          findings: p.issues.map((title, i) => ({
            id: `F${i + 1}`,
            title,
            severity: 'med' as const,
            detail: '',
            state: 'open' as const,
          })),
          provider: small.id,
          model: out.model,
          endedAt: now(),
        })
        .where(eq(codeReviewReports.id, reportId))
        .run();
      const label = verdictLabel('pre', p.verdict, p.issues.length);
      events.append({
        type: 'code_review.pre_reviewed',
        subjectType: 'code_review',
        subjectId: id,
        data: { reportId, verdict: p.verdict, issues: p.issues.length, auto },
      });
      await deps
        .notify?.({ title: `#${r.number} ${label}`, body: r.title, route: 'reviews' })
        .catch((e: unknown) => onError(e, 'notifying'));
    } catch (e) {
      db.update(codeReviewReports)
        .set({ status: 'error', error: message(e).slice(0, 2000), endedAt: now() })
        .where(eq(codeReviewReports.id, reportId))
        .run();
      if (!auto) throw e;
      onError(e, 'pre-reviewing a PR');
    } finally {
      preRunning = null;
    }
    return db.select().from(codeReviewReports).where(eq(codeReviewReports.id, reportId)).get()!;
  }

  /**
   * Pre-reviews the next PR without a verdict on its head, when the setting is on and memory has
   * room. One at a time.
   */
  async function preReviewNext(): Promise<string | null> {
    const s = deps.settings.get();
    if (!s['features.reviews'] || !s['review.preReview'] || preRunning) return null;
    if (deps.canPreReview && !deps.canPreReview()) return null;
    if (!deps.providers.find('small_model')) return null;
    const next = db
      .select()
      .from(codeReviews)
      .orderBy(desc(codeReviews.prUpdatedAt))
      .all()
      .filter((r) => listed(r) && !r.hidden && !r.posted && r.headSha)
      .find((r) => !reports(r.id).some((x) => x.sha === r.headSha));
    if (!next) return null;
    await preReview(next.id, true);
    return next.id;
  }

  // D11.4 Files and threads -------------------------------------------------------------------

  async function files(id: string): Promise<ReviewFile[]> {
    const r = row(id);
    if (r.checkoutState !== 'ready' || !r.checkout)
      throw new StruktError(
        'CONFLICT',
        r.checkoutState === 'preparing'
          ? 'The PR is still being checked out.'
          : r.checkoutState === 'failed'
            ? `The PR's checkout failed: ${r.checkoutError ?? 'no reason given'}. Check it out again.`
            : 'Check out the PR first to see its files.',
      );
    const { path: cwd, mergeBase, sha } = r.checkout;
    const [numstat, names] = await Promise.all([
      git(['diff', '--numstat', '-z', '--no-renames', mergeBase, sha], { cwd }),
      git(['diff', '--name-status', '-z', '--no-renames', mergeBase, sha], { cwd }),
    ]);
    const status = new Map<string, ReviewFile['status']>();
    const parts = names.split('\0').filter(Boolean);
    for (let i = 0; i + 1 < parts.length; i += 2)
      status.set(parts[i + 1]!, parts[i] === 'A' ? 'added' : parts[i] === 'D' ? 'deleted' : 'modified');
    const count = (s: string | undefined) => (s === undefined || s === '-' ? null : Number(s));
    return numstat
      .split('\0')
      .filter(Boolean)
      .map((rec) => {
        const [added, deleted, ...rest] = rec.split('\t');
        const p = rest.join('\t');
        return {
          path: p,
          status: status.get(p) ?? 'modified',
          added: count(added),
          deleted: count(deleted),
          viewed: r.viewed[p] === sha,
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async function fileDiff(
    input: z.input<typeof ReviewFileInput>,
  ): Promise<{ path: string; diff: string; sha: string }> {
    const { codeReviewId, path: file } = ReviewFileInput.parse(input);
    const list = await files(codeReviewId);
    if (!list.some((f) => f.path === file))
      throw new StruktError('NOT_FOUND', `${file} isn't changed in this PR.`);
    const { checkout } = row(codeReviewId) as CodeReviewRow & { checkout: ReviewCheckout };
    const diff = await git(['diff', '--no-renames', checkout.mergeBase, checkout.sha, '--', file], {
      cwd: checkout.path,
    });
    return { path: file, diff: diff.slice(0, 2_000_000), sha: checkout.sha };
  }

  async function threads(id: string): Promise<{ threads: ReviewThread[]; conversation: ThreadComment[] }> {
    const r = row(id);
    const host = hostOf(r);
    if (!host.listPrComments) return { threads: [], conversation: [] };
    const all = await host.listPrComments(refOf(r), r.number);
    const plain = (c: (typeof all)[number]): ThreadComment => ({
      id: c.id,
      author: c.author,
      bot: c.bot,
      body: c.body,
      createdAt: c.createdAt.getTime(),
    });
    const byId = new Map<string, ReviewThread>();
    const out: ReviewThread[] = [];
    for (const c of all) {
      if (!c.path) continue;
      const parent = c.replyTo ? byId.get(c.replyTo) : undefined;
      if (parent) {
        parent.comments.push(plain(c));
        byId.set(c.id, parent);
        continue;
      }
      const t: ReviewThread = {
        id: c.id,
        path: c.path,
        line: c.line ?? null,
        side: c.side ?? 'new',
        comments: [plain(c)],
      };
      byId.set(c.id, t);
      out.push(t);
    }
    return { threads: out, conversation: all.filter((c) => !c.path).map(plain) };
  }

  // Draft -------------------------------------------------------------------------------------

  function editDraft(id: string, change: (d: ReviewDraft) => void): CodeReviewDetail {
    const r = row(id);
    const d: ReviewDraft = structuredClone(
      r.reviewDraft ?? { event: 'comment', body: '', comments: [], editedAt: 0 },
    );
    change(d);
    d.edited = true;
    d.editedAt = now();
    return detail(patch(id, { reviewDraft: d }));
  }

  // D11.5 Review chat -------------------------------------------------------------------------

  const CHAT_INSTRUCTIONS = `You answer questions about someone else's pull request for the person reviewing it. You are in a read-only checkout of the PR's head and may read the whole repo. Never change a file, push, or comment on the host. When you ran something to check an answer, say what you ran and what it showed. Keep answers short and concrete, with file:line references.`;

  async function closeChat(id: string): Promise<void> {
    const c = chats.get(id);
    chats.delete(id);
    await c?.session.close().catch((e: unknown) => onError(e, 'closing a review chat'));
  }

  function messages(id: string): { messages: CodeReviewMessageRow[]; answering: boolean } {
    row(id);
    return {
      messages: db
        .select()
        .from(codeReviewMessages)
        .where(eq(codeReviewMessages.codeReviewId, id))
        .orderBy(asc(codeReviewMessages.at), asc(codeReviewMessages.id))
        .all(),
      answering: answering.has(id),
    };
  }

  function say(
    id: string,
    role: CodeReviewMessageRow['role'],
    text: string,
    quote?: ReviewQuote,
  ): CodeReviewMessageRow {
    const msgId = newId('crm');
    db.insert(codeReviewMessages)
      .values({ id: msgId, codeReviewId: id, role, text, ...(quote ? { quote } : {}), at: now() })
      .run();
    return db.select().from(codeReviewMessages).where(eq(codeReviewMessages.id, msgId)).get()!;
  }

  function ask(
    input: z.input<typeof AskReviewInput>,
  ): (CodeReviewMessageRow & { warning?: string }) | { held: string } {
    const { codeReviewId: id, text, quote, anyway } = AskReviewInput.parse(input);
    if (answering.has(id)) throw new StruktError('CONFLICT', 'The review chat is still answering.');
    row(id);
    checkoutRoot();
    // Layer 7: a warning when memory is tight, held for Send anyway at critical, refused at emergency.
    const requirement = deps.chatHold?.(anyway === true) ?? { send: true as const };
    if (!requirement.send) return { held: requirement.held };
    const mine = say(id, 'user', text, quote);
    answering.add(id);
    const job = (async () => {
      try {
        const r = await readyCheckout(id);
        const purpose =
          r.allowTests && deps.settings.get()['review.runTests'] !== 'never' ? 'review_tests' : 'review';
        let chat = chats.get(id);
        if (chat && chat.purpose !== purpose) {
          await closeChat(id);
          chat = undefined;
        }
        if (!chat) {
          const s = await sessionFor(r, CHAT_INSTRUCTIONS, r.chatSession ?? undefined);
          chat = {
            session: s.session,
            events: s.session.events[Symbol.asyncIterator](),
            purpose: s.purpose,
            provider: s.provider,
            model: s.model,
          };
          chats.set(id, chat);
        }
        const live = chat;
        const prompt = quote
          ? `About ${quote.path} lines ${quote.from}-${quote.to}:\n\`\`\`\n${quote.text}\n\`\`\`\n${text}`
          : text;
        const out = await trackedTurn(
          { provider: live.provider, model: live.model, name: `Review chat on #${r.number}` },
          () => turn(live.events, live.session, prompt, (sessionId) => patch(id, { chatSession: sessionId })),
        );
        if (out.failure) {
          say(id, 'error', out.failure);
          await closeChat(id);
        } else say(id, 'assistant', out.answer || 'No answer.');
      } catch (e) {
        say(id, 'error', message(e));
      } finally {
        answering.delete(id);
      }
    })();
    void track(job);
    return 'warning' in requirement && requirement.warning ? { ...mine, warning: requirement.warning } : mine;
  }

  // D11.6 Post --------------------------------------------------------------------------------

  const POST_TITLE: Record<Verdict, (n: number) => string> = {
    approve: (n) => `Approve #${n}`,
    request_changes: (n) => `Request changes on #${n}`,
    comment: (n) => `Comment on #${n}`,
  };

  async function post(
    input: z.input<typeof PostReviewInput>,
    sending?: OutboxItem,
  ): Promise<CodeReviewDetail & { queued?: OutboxItem }> {
    const { codeReviewId: id, event } = PostReviewInput.parse(input);
    const r = row(id);
    // Sent from the Outbox after a review went from here already: nothing posts twice.
    if (sending && r.posted && r.posted.at >= sending.createdAt) return detail(r);
    const host = hostOf(r);
    if (!host.postReview || !host.capabilities.has('postReview'))
      throw new StruktError('CONFLICT', `${host.displayName} can't take reviews from Strukt.`);
    if (r.state !== 'open') throw new StruktError('CONFLICT', `#${r.number} is ${r.state}.`);
    const draft = r.reviewDraft;
    const body = draft?.body.trim() ?? '';
    const comments = (draft?.comments ?? []).filter((c) => c.include);
    if (event !== 'approve' && !body)
      throw new StruktError('INVALID_INPUT', 'Write a summary first. It is posted with the review.');
    const sha = r.checkout?.sha ?? r.headSha;
    if (!sha) throw new StruktError('CONFLICT', "Strukt hasn't read this PR's head yet. Check now first.");
    if (deps.offline?.() && deps.outbox) {
      if (sending) throw offlineError(host.displayName);
      // Offline: it waits for your Send, with the draft as it is then. Asked again, it's the same item.
      const lines = comments.length;
      const queued = deps.outbox.hold({
        kind: 'post_review',
        key: `post_review:${id}`,
        title: POST_TITLE[event](r.number),
        detail: `${r.title}. ${lines ? `${lines} line ${lines === 1 ? 'comment' : 'comments'}` : 'No line comments'}, on ${host.displayName}.`,
        payload: { codeReviewId: id, event },
      });
      return { ...detail(r), queued };
    }
    const made = await host.postReview(refOf(r), r.number, {
      event,
      body,
      commitSha: sha,
      comments: comments.map((c) => ({ path: c.path, line: c.line, side: c.side, body: c.body })),
    });
    events.append({
      type: 'code_review.posted',
      subjectType: 'code_review',
      subjectId: id,
      data: { event, comments: comments.length, url: made.url },
    });
    return detail(
      patch(id, {
        posted: { event, at: now(), url: made.url, sha, comments: comments.length },
        reviewDraft: null,
      }),
    );
  }

  deps.outbox?.register('post_review', async (p, item) => {
    await post({ codeReviewId: String(p.codeReviewId), event: p.event as Verdict, confirmed: true }, item);
  });

  return {
    /** Every listed PR (or the hidden ones), newest change first, and each host's last sync. */
    list(input: z.input<typeof ListCodeReviewsInput> = {}) {
      const { hidden } = ListCodeReviewsInput.parse(input);
      const all = db
        .select()
        .from(codeReviews)
        .orderBy(desc(codeReviews.prUpdatedAt), desc(codeReviews.createdAt))
        .all()
        .filter(listed);
      const hosts: HostSync[] = reviewHosts().map((h) => {
        const st = hostState.get(h.id);
        return {
          provider: h.id,
          displayName: hostName(h.id),
          syncedAt: st?.syncedAt ?? null,
          error: st?.error ?? null,
          count: st?.count ?? 0,
          on: h.on,
        };
      });
      return {
        items: all.filter((r) => r.hidden === Boolean(hidden)).map(summary),
        hiddenCount: all.filter((r) => r.hidden).length,
        hosts,
      };
    },
    get: (input: z.input<typeof CodeReviewIdInput>) =>
      detail(row(CodeReviewIdInput.parse(input).codeReviewId)),
    /** Reads review requests from the code hosts now (all, or one). */
    sync,
    addByLink,
    async hide(input: z.input<typeof CodeReviewIdInput>): Promise<CodeReviewDetail> {
      const { codeReviewId: id } = CodeReviewIdInput.parse(input);
      row(id);
      patch(id, { hidden: true });
      await removeCheckout(id);
      events.append({ type: 'code_review.hidden', subjectType: 'code_review', subjectId: id, data: {} });
      return detail(row(id));
    },
    unhide(input: z.input<typeof CodeReviewIdInput>): CodeReviewDetail {
      const { codeReviewId: id } = CodeReviewIdInput.parse(input);
      row(id);
      return detail(patch(id, { hidden: false }));
    },
    /** Makes or updates the checkout in the background; `get` shows its state. */
    checkout(input: z.input<typeof CodeReviewIdInput>): CodeReviewDetail {
      const { codeReviewId: id } = CodeReviewIdInput.parse(input);
      void prepare(id).catch((e: unknown) => onError(e, 'checking out a PR'));
      return detail(row(id));
    },
    /** Waits for the checkout (tests and the CLI). */
    prepare: (id: string) => prepare(id),
    async removeCheckout(input: z.input<typeof CodeReviewIdInput>): Promise<CodeReviewDetail> {
      return detail(await removeCheckout(CodeReviewIdInput.parse(input).codeReviewId));
    },
    cleanup,
    review: (input: z.input<typeof CodeReviewIdInput>) =>
      reportView(startReview(CodeReviewIdInput.parse(input).codeReviewId))!,
    preReview: async (input: z.input<typeof CodeReviewIdInput>) =>
      reportView(await preReview(CodeReviewIdInput.parse(input).codeReviewId, false))!,
    preReviewNext,
    reports: (input: z.input<typeof CodeReviewIdInput>) =>
      reports(CodeReviewIdInput.parse(input).codeReviewId).map((r) => reportView(r)!),
    files: (input: z.input<typeof CodeReviewIdInput>) => files(CodeReviewIdInput.parse(input).codeReviewId),
    fileDiff,
    threads: (input: z.input<typeof CodeReviewIdInput>) =>
      threads(CodeReviewIdInput.parse(input).codeReviewId),
    markViewed(input: z.input<typeof MarkViewedInput>): ReviewFile[] | Promise<ReviewFile[]> {
      const { codeReviewId: id, path: file, viewed } = MarkViewedInput.parse(input);
      const r = row(id);
      const next = { ...r.viewed };
      if (viewed && r.checkout) next[file] = r.checkout.sha;
      else delete next[file];
      patch(id, { viewed: next });
      return files(id);
    },
    saveDraft(input: z.input<typeof SaveDraftInput>): CodeReviewDetail {
      const { codeReviewId, event, body } = SaveDraftInput.parse(input);
      return editDraft(codeReviewId, (d) => {
        if (event) d.event = event;
        if (body !== undefined) d.body = body;
      });
    },
    addComment(input: z.input<typeof AddDraftCommentInput>): CodeReviewDetail {
      const { codeReviewId, path: file, line, side, body } = AddDraftCommentInput.parse(input);
      return editDraft(codeReviewId, (d) => {
        if (d.comments.length >= 200)
          throw new StruktError('INVALID_INPUT', 'A review holds at most 200 comments.');
        const c: DraftComment = { id: newId('cmt'), path: file, line, side, body, include: true };
        d.comments.push(c);
      });
    },
    updateComment(input: z.input<typeof UpdateDraftCommentInput>): CodeReviewDetail {
      const { codeReviewId, commentId, body, include } = UpdateDraftCommentInput.parse(input);
      return editDraft(codeReviewId, (d) => {
        const c = d.comments.find((x) => x.id === commentId);
        if (!c) throw new StruktError('NOT_FOUND', 'That comment is gone.');
        if (body !== undefined) c.body = body;
        if (include !== undefined) c.include = include;
      });
    },
    removeComment(input: z.input<typeof DraftCommentIdInput>): CodeReviewDetail {
      const { codeReviewId, commentId } = DraftCommentIdInput.parse(input);
      return editDraft(codeReviewId, (d) => {
        const before = d.comments.length;
        d.comments = d.comments.filter((x) => x.id !== commentId);
        if (d.comments.length === before) throw new StruktError('NOT_FOUND', 'That comment is gone.');
      });
    },
    messages: (input: z.input<typeof CodeReviewIdInput>) =>
      messages(CodeReviewIdInput.parse(input).codeReviewId),
    ask,
    async allowTests(input: z.input<typeof AllowTestsInput>): Promise<CodeReviewDetail> {
      const { codeReviewId: id, allow } = AllowTestsInput.parse(input);
      if (allow && deps.settings.get()['review.runTests'] === 'never')
        throw new StruktError(
          'CONFLICT',
          'Tests in review checkouts are turned off in Settings › Code Review.',
        );
      patch(id, { allowTests: allow });
      // The chat's next question starts a session with the new rule.
      await closeChat(id);
      return detail(row(id));
    },
    post: (input: z.input<typeof PostReviewInput>) => post(input),
    async attachImage(input: z.input<typeof AttachImageInput>): Promise<{ url: string; markdown: string }> {
      const { codeReviewId: id, name, contentType, data } = AttachImageInput.parse(input);
      const r = row(id);
      const host = hostOf(r);
      if (!host.uploadImage || !host.capabilities.has('uploadImage'))
        throw new StruktError(
          'CONFLICT',
          `${host.displayName} doesn't take image uploads from Strukt. Paste a link instead.`,
        );
      const bytes = Uint8Array.from(Buffer.from(data, 'base64'));
      if (!bytes.length || bytes.length > MAX_IMAGE)
        throw new StruktError('INVALID_INPUT', 'Images can be up to 10 MB.');
      const image: ImageUpload = { name, contentType, bytes };
      const { url } = await host.uploadImage(refOf(r), image);
      return { url, markdown: `![${name.replace(/[[\]]/g, '')}](${url})` };
    },
    /** PRs with a checkout, as the governor counts them: their processes carry the review's id. */
    governed(): { id: string; projectId: string; title: string; status: string }[] {
      return db
        .select()
        .from(codeReviews)
        .all()
        .filter((r) => r.checkout || preparing.has(r.id))
        .map((r) => ({
          id: r.id,
          projectId: r.projectId ?? '',
          title: `Review #${r.number}`,
          status: 'review_checkout',
        }));
    },
    /** Something is checking out, reviewing or answering. */
    busy: () => jobs.size > 0,
    async idle(): Promise<void> {
      while (jobs.size) await Promise.allSettled([...jobs]);
    },
    async shutdown(): Promise<void> {
      await Promise.allSettled([...jobs]);
      for (const id of [...chats.keys()]) await closeChat(id);
    },
  };
}
export type CodeReviewService = ReturnType<typeof createCodeReview>;
