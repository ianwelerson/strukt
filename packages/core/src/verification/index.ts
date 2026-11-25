/**
 * Verification (D14.2): the preview check and the visual match requirements.
 *
 * - Preview check: once the commit is pushed, Strukt waits for that commit's preview (8 minutes
 *   at most, saying what did deploy), opens it in the checks browser at each screen size and
 *   keeps the screenshots. It passes only on screenshots of a preview of that exact commit; a
 *   preview older than the commit fails it.
 * - Visual match: the same pages of the design reference at the same sizes, compared pixel by
 *   pixel; every size must be within the tolerance (0.1% by default).
 * - Both pass without running only for a listed reason: turned off, not a UI change, nothing to
 *   check against, or your confirmation for this commit (no visual change; the difference is
 *   intended). Nothing else skips them.
 *
 * Screenshots live in the space's notes folder (.strukt/local/evidence), never on a branch.
 */
import {
  and,
  desc,
  eq,
  inArray,
  verifyRuns,
  type Database,
  type Environment,
  type Json,
  type Space,
  type VerifyRunRow,
  type VerifyShot,
} from '@strukt/db';
import { branchState, excludeStruktLocal, filesBetween, git, type BranchState } from '@strukt/git';
import type { CodeHostProvider, ProviderRegistry, RepoRef } from '@strukt/providers';
import {
  DEFAULT_SCREEN_SIZES,
  listOf,
  newId,
  onlyNonUi,
  parseFlow,
  parseRequestRules,
  parseScreenSizes,
  PREVIEW_WAIT_MS,
  previewUrl,
  sizeLabel,
  StruktError,
  templateNamesCommit,
  waitForPreview,
  type PreviewSeen,
  type PreviewVerdict,
  type ScreenSize,
} from '@strukt/shared';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { EnvironmentsService } from '../environments';
import type { ProjectsService } from '../projects';
import type { Settings, SettingsService } from '../settings';
import type { SpacesService } from '../spaces';
import {
  requirementPasses,
  type RequirementCheck,
  type RequirementResult,
  type WorkflowContext,
  type WorkflowsService,
} from '../workflows/engine';
import type { PrsService } from '../workflows/prs';
import type { VerifyPort } from './port';
import type { ReferencesService, ResolvedReference } from './references';

export * from './port';
export * from './references';
export * from './evidence';
export * from './sync';

// Inputs ---------------------------------------------------------------------------------------

export const VerifySpaceInput = z.object({ spaceId: z.string().min(1) }).strict();
/** Requirements that pass with your confirmation for one commit. */
export const CONFIRMABLE_REQUIREMENTS = ['preview', 'visual_match'] as const;
export const ConfirmRequirementInput = z
  .object({ spaceId: z.string().min(1), requirement: z.enum(CONFIRMABLE_REQUIREMENTS) })
  .strict();
export const VerifyImageInput = z
  .object({
    runId: z.string().min(1),
    /** A screenshot's index in the run, or the run's GIF. */
    shot: z.union([z.number().int().min(0).max(500), z.literal('gif')]),
  })
  .strict();

// Views ----------------------------------------------------------------------------------------

export interface ShotView {
  index: number;
  role: VerifyShot['role'];
  page: string;
  size: string;
  width: number;
  height: number;
  /** Visual match: percent of pixels that differ from the After shot. */
  diffPercent: number | null;
  uploaded: boolean;
}

export interface RunView {
  id: string;
  kind: VerifyRunRow['kind'];
  sha: string;
  status: VerifyRunRow['status'];
  reason: string;
  previewUrl: string | null;
  previewSha: string | null;
  startedAt: number;
  endedAt: number | null;
  shots: ShotView[];
  gif: boolean;
  video: boolean;
  /** Requests that create real data, answered with a fake success. */
  faked: { method: string; url: string; rule: string }[];
}

export interface VerificationView {
  spaceId: string;
  sha: string | null;
  /** The change touches UI files; null before there are commits. */
  ui: boolean | null;
  files: number;
  /** Where previews come from; null when the project has none set up. */
  source: { template: string | null; host: string | null } | null;
  sizes: string[];
  tolerance: number;
  references: { id: string; name: string; kind: string; role: string }[];
  preview: RunView | null;
  visual: RunView | null;
  evidence: RunView | null;
  browser: { installed: boolean; video: boolean; version: string };
  running: boolean;
}

// Service --------------------------------------------------------------------------------------

export interface VerificationDeps {
  database: Database;
  spaces: SpacesService;
  projects: ProjectsService;
  environments: EnvironmentsService;
  settings: SettingsService;
  providers: ProviderRegistry;
  workflows: WorkflowsService;
  prs: PrsService;
  references: ReferencesService;
  port?: VerifyPort;
  /** How long to wait for a preview, and how often to look (tests shorten them). */
  previewWaitMs?: number;
  previewEveryMs?: number;
  now?: () => number;
  onError?: (error: unknown, context: string) => void;
}

const short = (sha: string | null | undefined) => (sha ?? '').slice(0, 7);
const noQuery = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
};
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
const pct = (ratio: number) => {
  const p = ratio * 100;
  return p >= 10 ? p.toFixed(0) : p >= 1 ? p.toFixed(1) : p.toFixed(2);
};
const pageSlug = (page: string) =>
  page === '/' ? '' : `-${page.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

interface Subject {
  sha: string;
  committedAt: number;
  files: string[];
  ui: boolean;
}

export function createVerification(deps: VerificationDeps) {
  const { database, spaces, workflows, settings } = deps;
  const { db, events } = database;
  const now = deps.now ?? Date.now;
  const onError = deps.onError ?? (() => {});
  const subjects = new Map<string, Subject>();
  /** One verification job at a time per space. */
  const jobs = new Map<string, { sha: string; controller: AbortController; done: Promise<void> }>();
  let stopped = false;

  // Runs left open by a daemon that stopped didn't finish.
  db.update(verifyRuns)
    .set({ status: 'stopped', reason: 'Strukt stopped while it ran.', endedAt: Date.now() })
    .where(inArray(verifyRuns.status, ['waiting', 'running']))
    .run();

  // Records --------------------------------------------------------------------------------

  function latest(spaceId: string, sha: string, kind: VerifyRunRow['kind']): VerifyRunRow | undefined {
    return db
      .select()
      .from(verifyRuns)
      .where(and(eq(verifyRuns.spaceId, spaceId), eq(verifyRuns.sha, sha), eq(verifyRuns.kind, kind)))
      .orderBy(desc(verifyRuns.startedAt))
      .limit(1)
      .get();
  }

  function newest(spaceId: string, kind: VerifyRunRow['kind']): VerifyRunRow | undefined {
    return db
      .select()
      .from(verifyRuns)
      .where(and(eq(verifyRuns.spaceId, spaceId), eq(verifyRuns.kind, kind)))
      .orderBy(desc(verifyRuns.startedAt))
      .limit(1)
      .get();
  }

  function getRun(id: string): VerifyRunRow {
    const r = db.select().from(verifyRuns).where(eq(verifyRuns.id, id)).get();
    if (!r) throw new StruktError('NOT_FOUND', 'That check is gone.');
    return r;
  }

  function startRun(spaceId: string, sha: string, kind: VerifyRunRow['kind'], reason: string): VerifyRunRow {
    const row = db
      .insert(verifyRuns)
      .values({ id: newId('vr'), spaceId, sha, kind, status: 'waiting', reason, startedAt: now() })
      .returning()
      .get();
    events.append({
      type: `verify.${kind}_started`,
      subjectType: 'space',
      subjectId: spaceId,
      data: { runId: row.id, sha },
    });
    return row;
  }

  function patchRun(id: string, set: Partial<VerifyRunRow>) {
    db.update(verifyRuns).set(set).where(eq(verifyRuns.id, id)).run();
  }

  function endRun(
    row: VerifyRunRow,
    status: VerifyRunRow['status'],
    reason: string,
    set: Partial<VerifyRunRow> = {},
  ) {
    patchRun(row.id, { ...set, status, reason, endedAt: now() });
    events.append({
      type: `verify.${row.kind}_${status === 'passed' ? 'passed' : 'failed'}`,
      subjectType: 'space',
      subjectId: row.spaceId,
      data: { runId: row.id, sha: row.sha, status, reason },
    });
  }

  // What is being checked --------------------------------------------------------------------

  async function subjectOf(space: Space, git0: BranchState): Promise<Subject> {
    const key = `${space.id}:${git0.head}:${git0.mergeBase}`;
    const known = subjects.get(key);
    if (known) return known;
    const cwd = space.worktreePath!;
    const files = await filesBetween(cwd, git0.mergeBase, git0.head).catch(() => []);
    const ct = Number(
      (await git(['show', '-s', '--format=%ct', git0.head], { cwd }).catch(() => '0')).trim(),
    );
    const s: Subject = {
      sha: git0.head,
      committedAt: ct * 1000,
      files,
      ui: !onlyNonUi(files, settings.get({ spaceId: space.id })['verify.nonUiFiles']),
    };
    if (subjects.size > 200) subjects.clear();
    subjects.set(key, s);
    return s;
  }

  const envOf = (space: Space): Environment | undefined =>
    deps.environments.resolve(space.projectId, space.environmentId ?? undefined);

  function hostFor(space: Space): { host: CodeHostProvider; repo: RepoRef } | null {
    const project = deps.projects.summary(space.projectId);
    const found = deps.providers.codeHostFor(project.remoteUrl);
    const host = found ? deps.providers.find('code_host', found.provider) : undefined;
    return host && found ? { host, repo: found.repo } : null;
  }

  /** Where the space's previews come from: the environment's template, or the code host. */
  function sourceOf(
    space: Space,
  ): { template: string | null; host: { host: CodeHostProvider; repo: RepoRef } | null } | null {
    const template = envOf(space)?.previewUrlTemplate?.trim() || null;
    const h = hostFor(space);
    const host = h && h.host.capabilities.has('previews') && h.host.previewFor ? h : null;
    return template || host ? { template, host } : null;
  }

  function sizesFor(space: Space, s: Settings): ScreenSize[] {
    const own = s['verify.sizes'].trim();
    if (own) {
      try {
        const parsed = parseScreenSizes(own);
        if (parsed.length) return parsed;
      } catch (e) {
        onError(e, 'reading the screen sizes setting');
      }
    }
    for (const r of deps.references.visualTargets(space))
      if (r.sizes)
        try {
          const parsed = parseScreenSizes(r.sizes);
          if (parsed.length) return parsed;
        } catch {
          // Checked when saved.
        }
    return [...DEFAULT_SCREEN_SIZES];
  }

  const pagesOf = (s: Settings) => {
    const p = listOf(s['verify.paths']).filter((x) => x.startsWith('/'));
    return p.length ? p : ['/'];
  };

  function pageUrl(base: string, page: string, env: Environment | undefined): string {
    // Pages are paths under the base, which keeps its own path and query (a preview token).
    const u = new URL(base);
    if (page !== '/') u.pathname = `${u.pathname.replace(/\/$/, '')}${page}`;
    for (const [k, v] of Object.entries(env?.queryParams ?? {})) u.searchParams.set(k, v);
    return u.toString();
  }

  const evidenceDir = (space: Space, sha: string) =>
    path.join(space.worktreePath!, '.strukt', 'local', 'evidence', short(sha));

  /** The rules for requests that create real data; a bad setting fails loudly, not open. */
  function fakeRules(s: Settings) {
    try {
      return parseRequestRules(s['verify.realDataRequests']);
    } catch (e) {
      throw new StruktError(
        'INVALID_INPUT',
        `Requests that create real data: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  function flowOf(s: Settings) {
    try {
      return parseFlow(s['verify.flow'], { testEmail: s['verify.testEmail'] });
    } catch (e) {
      throw new StruktError('INVALID_INPUT', e instanceof Error ? e.message : String(e));
    }
  }

  // Finding the preview ----------------------------------------------------------------------

  /** A CMS preview token for the environment's workspace, when the project names the parameter. */
  async function cmsToken(space: Space): Promise<[string, string] | null> {
    const param = settings.get({ spaceId: space.id })['verify.cmsTokenParam'].trim();
    const workspace = envOf(space)?.cmsWorkspace;
    if (!param || !workspace) return null;
    const cms = deps.providers.all('cms').find((c) => c.capabilities.has('previewToken') && c.previewToken);
    if (!cms) return null;
    return [param, await cms.previewToken!(workspace)];
  }

  async function lookup(space: Space, sha: string, signal: AbortSignal): Promise<PreviewSeen | null> {
    const src = sourceOf(space);
    if (!src) return null;
    const pr = deps.prs.prOf(space.id);
    const prNumber = pr?.state === 'open' ? pr.number : null;
    if (src.host) {
      const seen = await src.host.host.previewFor!(src.host.repo, {
        branch: space.branch,
        sha,
        pr: prNumber,
      });
      if (seen) return { source: `${src.host.host.displayName}'s deployments`, ...seen };
    }
    if (src.template) {
      const url = previewUrl(src.template, { branch: space.branch, sha, pr: prNumber });
      if (!url) return { url: '', state: 'missing', source: 'the PR (the template needs its number)' };
      const s = settings.get({ spaceId: space.id });
      const seen = await deps.port!.probe(url, {
        ...(s['verify.commitHeader'] ? { commitHeader: s['verify.commitHeader'] } : {}),
        signal,
      });
      // A template with the commit in it names the commit by its URL.
      if (seen.state === 'ready' && !seen.sha && templateNamesCommit(src.template))
        return { ...seen, sha, source: 'the preview URL' };
      return seen;
    }
    return null;
  }

  function describe(seen: PreviewSeen | null, verdict: PreviewVerdict, sha: string, final: boolean): string {
    const where = seen?.url ? ` at ${hostOf(seen.url)}` : '';
    const waited = final
      ? ` Waited ${Math.round((deps.previewWaitMs ?? PREVIEW_WAIT_MS) / 60_000)} minutes.`
      : '';
    switch (verdict) {
      case 'ready':
        return `The preview of ${short(sha)} is up${where}.`;
      case 'building':
        return `The preview of ${short(sha)} is still deploying${where}.${waited}`;
      case 'failed':
        return `The preview of ${short(sha)} failed to deploy${where}.`;
      case 'stale': {
        const what = seen?.sha
          ? short(seen.sha)
          : seen?.deployedAt
            ? `a deploy from ${new Date(seen.deployedAt).toISOString().slice(11, 16)} UTC`
            : 'an earlier commit';
        return `The preview${where} is of ${what}, older than ${short(sha)}${seen?.source ? ` (from ${seen.source})` : ''}.${waited}`;
      }
      case 'unknown':
        return `Strukt can't tell which commit the preview${where} is of. Put {sha} in the preview URL template, or name the header that carries the commit.`;
      case 'missing':
        return final
          ? `No preview of ${short(sha)} appeared${where}.${waited}`
          : `Waiting for the preview of ${short(sha)}${where}.`;
    }
  }

  // Jobs -------------------------------------------------------------------------------------

  function startJob(space: Space, sha: string, work: (signal: AbortSignal) => Promise<void>) {
    const prev = jobs.get(space.id);
    if (prev && prev.sha === sha) return;
    prev?.controller.abort();
    const controller = new AbortController();
    const done = work(controller.signal)
      .catch((e: unknown) => onError(e, 'verifying a space'))
      .finally(() => {
        if (jobs.get(space.id)?.controller === controller) jobs.delete(space.id);
        if (!stopped) workflows.later(space.id);
      });
    jobs.set(space.id, { sha, controller, done });
  }

  async function capture(
    space: Space,
    sha: string,
    role: VerifyShot['role'],
    base: string,
    opts: { record?: boolean; signal: AbortSignal; sizes: ScreenSize[]; waitFor?: string | null },
  ) {
    const s = settings.get({ spaceId: space.id });
    const env = envOf(space);
    const out = evidenceDir(space, sha);
    mkdirSync(out, { recursive: true });
    await excludeStruktLocal(space.worktreePath!).catch(() => {});
    const flow = flowOf(s);
    const fake = fakeRules(s);
    const shots: VerifyShot[] = [];
    const faked: { method: string; url: string; rule: string }[] = [];
    const pageErrors: string[] = [];
    let gif: string | null = null;
    let video: string | null = null;
    const statuses: { page: string; status: number | null }[] = [];
    for (const [i, page] of pagesOf(s).entries()) {
      const r = await deps.port!.capture({
        url: pageUrl(base, page, env),
        sizes: opts.sizes,
        outDir: out,
        name: `${role}${pageSlug(page)}`,
        ...((opts.waitFor ?? s['verify.waitFor']) ? { waitFor: (opts.waitFor ?? s['verify.waitFor'])! } : {}),
        ...(flow.length && i === 0 ? { flow } : {}),
        record: Boolean(opts.record && flow.length && i === 0),
        fake,
        spaceId: space.id,
        signal: opts.signal,
      });
      for (const shot of r.shots) {
        shots.push({ role, page, width: shot.size.width, height: shot.size.height, path: shot.path });
        statuses.push({ page, status: shot.status });
      }
      faked.push(...r.faked);
      pageErrors.push(...r.pageErrors);
      gif ??= r.gif;
      video ??= r.video;
    }
    return { shots, faked, pageErrors, gif, video, statuses };
  }

  /** The preview check: wait for the commit's preview, then screenshot it at each size. */
  function startPreview(space: Space, subject: Subject) {
    startJob(space, subject.sha, async (signal) => {
      const row = startRun(
        space.id,
        subject.sha,
        'preview',
        `Waiting for the preview of ${short(subject.sha)}.`,
      );
      const commit = { sha: subject.sha, committedAt: subject.committedAt };
      try {
        const wait = await waitForPreview(() => lookup(space, subject.sha, signal), commit, {
          capMs: deps.previewWaitMs ?? PREVIEW_WAIT_MS,
          everyMs: deps.previewEveryMs ?? 10_000,
          signal,
          onSeen: (seen, verdict) =>
            patchRun(row.id, {
              status: 'waiting',
              reason: describe(seen, verdict, subject.sha, false),
              previewUrl: seen?.url ? noQuery(seen.url) : null,
              previewSha: seen?.sha ?? null,
              previewAt: seen?.deployedAt ?? null,
            }),
        });
        if (signal.aborted) return endRun(row, 'stopped', 'Stopped.');
        if (wait.verdict !== 'ready')
          return endRun(
            row,
            wait.verdict === 'unknown' ? 'error' : 'failed',
            describe(wait.seen, wait.verdict, subject.sha, true),
          );
        const seen = { ...wait.seen! };
        // Unpublished CMS content shows on the preview with the workspace's token (D14.6).
        const token = await cmsToken(space).catch((e: unknown) => {
          onError(e, 'getting a CMS preview token');
          return null;
        });
        if (token) {
          const u = new URL(seen.url);
          u.searchParams.set(token[0], token[1]);
          seen.url = u.toString();
        }
        const s = settings.get({ spaceId: space.id });
        const sizes = sizesFor(space, s);
        patchRun(row.id, {
          status: 'running',
          reason: `Taking screenshots of ${short(subject.sha)}'s preview at ${sizes.map(sizeLabel).join(', ')}.`,
        });
        const after = await capture(space, subject.sha, 'after', seen.url, {
          sizes,
          signal,
          record: s['prs.evidence'],
        });
        const data: Record<string, Json> = {
          faked: after.faked,
          pageErrors: after.pageErrors.slice(0, 20),
          gif: after.gif,
          video: after.video,
        };
        // Before: the live page (a "compare before / after" reference, else the environment's URL).
        const env = envOf(space);
        const compare = deps.references.compareSite(space);
        const beforeBase = compare?.src ?? env?.url ?? null;
        let shots = after.shots;
        if (beforeBase && s['prs.evidence'])
          try {
            const before = await capture(space, subject.sha, 'before', beforeBase, {
              sizes,
              signal,
              waitFor: compare?.waitFor ?? null,
            });
            shots = [...shots, ...before.shots];
          } catch (e) {
            data.beforeError = e instanceof Error ? e.message : String(e);
          }
        const bad = after.statuses.find((x) => x.status !== null && x.status >= 400);
        if (bad)
          return endRun(row, 'failed', `The preview answered ${bad.status} at ${bad.page}.`, { shots, data });
        const pages = pagesOf(s);
        const fakedNote = after.faked.length
          ? ` ${after.faked.length} request${after.faked.length === 1 ? '' : 's'} that create real data got a fake success.`
          : '';
        endRun(
          row,
          'passed',
          `Checked on ${short(subject.sha)}'s preview at ${sizes.length} size${sizes.length === 1 ? '' : 's'}${pages.length > 1 ? ` on ${pages.length} pages` : ''}.${fakedNote}`,
          { shots, data },
        );
      } catch (e) {
        if (signal.aborted) return endRun(row, 'stopped', 'Stopped.');
        endRun(row, 'failed', e instanceof Error ? e.message : String(e));
      }
    });
  }

  /** The visual match: the reference at the same pages and sizes, diffed against the preview. */
  function startVisual(space: Space, subject: Subject, preview: VerifyRunRow, ref: ResolvedReference) {
    startJob(space, subject.sha, async (signal) => {
      const row = startRun(space.id, subject.sha, 'visual', `Comparing with ${ref.name}.`);
      try {
        const s = settings.get({ spaceId: space.id });
        const tolerance = s['verify.tolerance'];
        const after = preview.shots.filter((x) => x.role === 'after');
        const sizes = [...new Map(after.map((x) => [`${x.width}x${x.height}`, x])).values()].map((x) => ({
          width: x.width,
          height: x.height,
        }));
        patchRun(row.id, { status: 'running' });
        const design = await capture(space, subject.sha, 'design', ref.src, {
          sizes,
          signal,
          waitFor: ref.waitFor,
        });
        const shots: VerifyShot[] = [];
        const worst: { label: string; ratio: number }[] = [];
        for (const d of design.shots) {
          const a = after.find((x) => x.page === d.page && x.width === d.width && x.height === d.height);
          if (!a || !existsSync(a.path)) {
            shots.push(d);
            continue;
          }
          const diff = await deps.port!.diff(a.path, d.path);
          shots.push({ ...d, diff: diff.ratio, box: diff.box });
          worst.push({
            label: `${d.page === '/' ? '' : `${d.page} at `}${d.width}×${d.height}`,
            ratio: diff.ratio,
          });
        }
        const over = worst.filter((w) => w.ratio * 100 > tolerance).sort((a, b) => b.ratio - a.ratio);
        if (over.length)
          return endRun(
            row,
            'failed',
            `${over.map((w) => `${w.label} differs by ${pct(w.ratio)}%`).join(', ')} (tolerance ${tolerance}%).`,
            { shots },
          );
        endRun(row, 'passed', `Within ${tolerance}% of ${ref.name} at every size.`, { shots });
      } catch (e) {
        if (signal.aborted) return endRun(row, 'stopped', 'Stopped.');
        endRun(row, 'failed', e instanceof Error ? e.message : String(e));
      }
    });
  }

  // Requirements ------------------------------------------------------------------------------------

  type Verdict = Omit<RequirementResult, 'requirement' | 'label'>;

  /** Why a requirement passes without running, or null when it must run. */
  async function previewSkip(ctx: {
    space: Space;
    git: BranchState | null;
    settings: Settings;
    approvals: Record<string, string>;
  }): Promise<Verdict | null> {
    if (!ctx.settings['verify.preview']) return { status: 'skipped', reason: 'Turned off.' };
    if (ctx.space.runMode === 'fast') return { status: 'skipped', reason: 'Fast skips the preview check.' };
    if (!ctx.git?.own.length || !ctx.space.worktreePath)
      return { status: 'pending', reason: 'No commits yet.' };
    const sub = await subjectOf(ctx.space, ctx.git);
    if (!sub.ui)
      return {
        status: 'skipped',
        reason: sub.files.length
          ? `Not a UI change: only files that aren't UI (${sub.files.length}).`
          : 'Not a UI change: no files changed.',
      };
    if (ctx.approvals.preview === sub.sha)
      return { status: 'skipped', reason: `You confirmed ${short(sub.sha)} has no visual change.` };
    if (!sourceOf(ctx.space))
      return {
        status: 'skipped',
        reason:
          'No preview is set up for this project, so the preview check is off. Add a preview URL template to its environment.',
      };
    return null;
  }

  function fromRun(run: VerifyRunRow | undefined, confirm: string): Verdict {
    if (!run) return { status: 'pending', reason: 'Not checked yet.', action: 'run' };
    switch (run.status) {
      case 'waiting':
      case 'running':
        return { status: 'running', reason: run.reason };
      case 'passed':
        return { status: 'passed', reason: run.reason };
      case 'failed':
        return { status: 'failed', reason: `${run.reason} ${confirm}`.trim(), action: 'confirm' };
      case 'error':
        return { status: 'waiting', reason: run.reason, action: 'run' };
      case 'stopped':
        return { status: 'pending', reason: 'Stopped. Check again when you are ready.', action: 'run' };
    }
  }

  /** Pending drives started from a requirement, so `idle()` can wait for them. */
  const driving = new Set<Promise<void>>();

  /** A requirement of the phase the space is in starts what it needs (the preview check, the match). */
  function kick(ctx: WorkflowContext) {
    if (stopped || jobs.has(ctx.space.id)) return;
    if (ctx.workflow.phases[ctx.data.phase]?.id !== ctx.phase.id) return;
    const p: Promise<void> = drive(ctx.space.id)
      .catch((e: unknown) => onError(e, 'starting the preview check'))
      .finally(() => driving.delete(p));
    driving.add(p);
  }

  const previewRequirement: RequirementCheck = async (ctx) => {
    const skip = await previewSkip({ ...ctx, approvals: ctx.data.approvals });
    if (skip) return skip;
    kick(ctx);
    const sub = await subjectOf(ctx.space, ctx.git!);
    if (!deps.port)
      return { status: 'waiting', reason: 'The checks browser runs only in the Strukt engine.' };
    const run = latest(ctx.space.id, sub.sha, 'preview');
    const v = fromRun(run, 'Fix it, or confirm there is no visual change.');
    // The screenshots must be newer than the commit (they always are for a run of this commit,
    // unless the clock moved; then the check runs again).
    if (v.status === 'passed' && run && run.startedAt < sub.committedAt)
      return { status: 'pending', reason: 'The screenshots are older than the commit.', action: 'run' };
    if (v.status === 'pending' && !run && !deps.prs.prOf(ctx.space.id))
      return { status: 'pending', reason: 'Checked once the commit is pushed and its preview is up.' };
    return v;
  };

  const visualRequirement: RequirementCheck = async (ctx) => {
    if (!ctx.git?.own.length || !ctx.space.worktreePath)
      return { status: 'pending', reason: 'No commits yet.' };
    const sub = await subjectOf(ctx.space, ctx.git);
    if (!sub.ui) return { status: 'skipped', reason: 'Not a UI change.' };
    if (ctx.data.approvals.visual_match === sub.sha)
      return { status: 'skipped', reason: `You confirmed the difference in ${short(sub.sha)} is intended.` };
    if (ctx.data.approvals.preview === sub.sha)
      return { status: 'skipped', reason: `You confirmed ${short(sub.sha)} has no visual change.` };
    const ref = deps.references.visualTargets(ctx.space)[0];
    if (!ref) return { status: 'skipped', reason: 'No visual reference for this project.' };
    const skip = await previewSkip({ ...ctx, approvals: ctx.data.approvals });
    kick(ctx);
    if (skip && skip.status === 'skipped')
      return {
        status: 'waiting',
        reason: `Needs the preview's screenshots to compare with ${ref.name}, and the preview check is off: ${skip.reason}`,
        action: 'confirm',
      };
    const preview = latest(ctx.space.id, sub.sha, 'preview');
    if (preview?.status !== 'passed')
      return { status: 'pending', reason: `Compared with ${ref.name} after the preview check.` };
    return fromRun(latest(ctx.space.id, sub.sha, 'visual'), 'Fix it, or confirm the difference is intended.');
  };

  workflows.registerRequirement('preview', previewRequirement);
  workflows.registerRequirement('visual_match', visualRequirement);

  // The Verify phase: the PR's CI (D10) and these checks, side by side.
  workflows.registerPhase('confirm', {
    async step(ctx, requirements) {
      await drive(ctx.space.id).catch((e: unknown) => onError(e, 'starting the preview check'));
      const ci = await deps.prs.ciStep(ctx);
      if (!ci.done) return ci;
      const open = requirements.find((g) => !requirementPasses(g.status));
      if (open)
        return {
          done: false,
          next: `${open.label}: ${open.reason}`,
          waiting: open.status === 'waiting' || open.status === 'failed',
        };
      return { done: true, next: ci.next };
    },
  });

  /**
   * Starts what the space's checks need next on its current commit: the preview check, then
   * the visual match. Does nothing while a job runs for that commit. `force` checks again.
   */
  async function drive(spaceId: string, force = false): Promise<void> {
    if (stopped || !deps.port) return;
    const space = spaces.get(spaceId);
    if (!space.worktreePath) return;
    const git0 = await branchState(space.worktreePath, space.base).catch(() => null);
    if (!git0?.own.length || git0.dirty.length) return;
    const job = jobs.get(spaceId);
    if (job?.sha === git0.head) return;
    const s = settings.get({ spaceId });
    const approvals = workflows.data(spaceId).approvals;
    const skip = await previewSkip({ space, git: git0, settings: s, approvals });
    const sub = await subjectOf(space, git0);
    if (!skip) {
      const run = latest(spaceId, sub.sha, 'preview');
      if (!run || (force && run.status !== 'passed')) {
        // Previews deploy after a push: wait for the PR unless you asked.
        if (!run && !force && !deps.prs.prOf(spaceId)) return;
        startPreview(space, sub);
        return;
      }
      if (run.status !== 'passed') return;
      const ref = deps.references.visualTargets(space)[0];
      if (!ref || approvals.visual_match === sub.sha) return;
      const visual = latest(spaceId, sub.sha, 'visual');
      if (!visual || (force && visual.status !== 'passed')) startVisual(space, sub, run, ref);
    }
  }

  // Views -------------------------------------------------------------------------------------

  function runView(r: VerifyRunRow | undefined): RunView | null {
    if (!r) return null;
    const d = r.data as { gif?: string | null; video?: string | null; faked?: RunView['faked'] };
    return {
      id: r.id,
      kind: r.kind,
      sha: r.sha,
      status: r.status,
      reason: r.reason,
      previewUrl: r.previewUrl,
      previewSha: r.previewSha,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      shots: r.shots.map((x, index) => ({
        index,
        role: x.role,
        page: x.page,
        size: `${x.width}×${x.height}`,
        width: x.width,
        height: x.height,
        diffPercent: typeof x.diff === 'number' ? Number((x.diff * 100).toFixed(3)) : null,
        uploaded: Boolean(x.url),
      })),
      gif: Boolean(d.gif),
      video: Boolean(d.video),
      faked: d.faked ?? [],
    };
  }

  async function state(spaceId: string): Promise<VerificationView> {
    const space = spaces.get(spaceId);
    const s = settings.get({ spaceId });
    const git0 = space.worktreePath
      ? await branchState(space.worktreePath, space.base).catch(() => null)
      : null;
    const sub = git0?.own.length ? await subjectOf(space, git0) : null;
    const src = sourceOf(space);
    const pick = (kind: VerifyRunRow['kind']) =>
      runView(sub ? (latest(spaceId, sub.sha, kind) ?? newest(spaceId, kind)) : newest(spaceId, kind));
    const b = deps.port?.browser();
    return {
      spaceId,
      sha: sub?.sha ?? null,
      ui: sub ? sub.ui : null,
      files: sub?.files.length ?? 0,
      source: src
        ? { template: src.template ? noQuery(src.template) : null, host: src.host?.host.displayName ?? null }
        : null,
      sizes: sizesFor(space, s).map(sizeLabel),
      tolerance: s['verify.tolerance'],
      references: deps.references
        .forSpace(space)
        .map((r) => ({ id: r.id, name: r.name, kind: r.kind, role: r.role })),
      preview: pick('preview'),
      visual: pick('visual'),
      evidence: pick('evidence'),
      browser: { installed: Boolean(b?.installed), video: Boolean(b?.video), version: b?.version ?? '' },
      running: jobs.has(spaceId),
    };
  }

  /** A screenshot (or the GIF) as a data URL, for the app. Only files in the space's evidence. */
  function image(input: z.input<typeof VerifyImageInput>): {
    dataUrl: string;
    width: number;
    height: number;
  } {
    const { runId, shot } = VerifyImageInput.parse(input);
    const run = getRun(runId);
    const space = spaces.get(run.spaceId);
    if (!space.worktreePath) throw new StruktError('NOT_FOUND', 'This space has no folder.');
    const root = path.join(space.worktreePath, '.strukt', 'local', 'evidence') + path.sep;
    const s = shot === 'gif' ? null : run.shots[shot];
    const file = shot === 'gif' ? (run.data as { gif?: string }).gif : s?.path;
    if (!file || !path.resolve(file).startsWith(root) || !existsSync(file))
      throw new StruktError('NOT_FOUND', 'That screenshot is gone.');
    if (statSync(file).size > 12 * 1024 * 1024)
      throw new StruktError('CONFLICT', 'That file is too large to show here.');
    const type = shot === 'gif' ? 'image/gif' : 'image/png';
    return {
      dataUrl: `data:${type};base64,${readFileSync(file).toString('base64')}`,
      width: s?.width ?? 0,
      height: s?.height ?? 0,
    };
  }

  return {
    state: (input: z.input<typeof VerifySpaceInput>) => state(VerifySpaceInput.parse(input).spaceId),
    image,
    drive,
    /** Checks the preview (and then the visual match) of the space's commit now. */
    async run(input: z.input<typeof VerifySpaceInput>): Promise<VerificationView> {
      const { spaceId } = VerifySpaceInput.parse(input);
      if (!deps.port)
        throw new StruktError('UNAVAILABLE', 'The checks browser runs only in the Strukt engine.');
      const b = deps.port.browser();
      if (!b.installed)
        throw new StruktError('CONFLICT', 'Install the checks browser first, in Settings › Pull requests.');
      const space = spaces.get(spaceId);
      if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder yet.');
      const g = await branchState(space.worktreePath, space.base);
      if (!g.own.length) throw new StruktError('CONFLICT', 'There are no commits to check.');
      if (g.dirty.length)
        throw new StruktError(
          'CONFLICT',
          'Commit or discard your changes first. Checks only run on a commit.',
        );
      jobs.get(spaceId)?.controller.abort();
      jobs.delete(spaceId);
      await drive(spaceId, true);
      return state(spaceId);
    },
    /** Stops the space's check that is running. */
    async stop(input: z.input<typeof VerifySpaceInput>): Promise<VerificationView> {
      const { spaceId } = VerifySpaceInput.parse(input);
      const job = jobs.get(spaceId);
      job?.controller.abort();
      await job?.done;
      return state(spaceId);
    },
    /**
     * Your confirmation for this commit: it has no visual change (the preview check), or its
     * difference from the reference is intended (the visual match). Only from you.
     */
    async confirm(input: z.input<typeof ConfirmRequirementInput>) {
      const { spaceId, requirement } = ConfirmRequirementInput.parse(input);
      const space = spaces.get(spaceId);
      if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder yet.');
      const g = await branchState(space.worktreePath, space.base);
      if (!g.own.length) throw new StruktError('CONFLICT', 'There are no commits to confirm.');
      workflows.patch(spaceId, (d) => {
        d.approvals[requirement] = g.head;
      });
      events.append({
        type: 'workflow.requirement_approved',
        subjectType: 'space',
        subjectId: spaceId,
        data: { requirement, sha: g.head },
      });
      return workflows.tick(spaceId);
    },
    browser: () => {
      const b = deps.port?.browser();
      return {
        installed: Boolean(b?.installed),
        video: Boolean(b?.video),
        version: b?.version ?? '',
        bytes: b?.bytes ?? null,
      };
    },
    async installBrowser() {
      if (!deps.port)
        throw new StruktError('UNAVAILABLE', 'The checks browser installs only in the Strukt engine.');
      events.append({ type: 'verify.browser_install_started', data: {} });
      const b = await deps.port.install();
      events.append({ type: 'verify.browser_installed', data: { version: b.version } });
      return { installed: b.installed, video: b.video, version: b.version, bytes: b.bytes };
    },
    latest,
    getRun,
    patchRun,
    startRun,
    endRun,
    subjectOf,
    sourceOf,
    hostFor,
    evidenceDir,
    envOf,
    sizesFor,
    /** Waits for jobs in flight (before the daemon stops). */
    async stopAll(): Promise<void> {
      stopped = true;
      for (const j of jobs.values()) j.controller.abort();
      await Promise.all([...jobs.values()].map((j) => j.done));
    },
    async idle(): Promise<void> {
      while (jobs.size || driving.size)
        await Promise.all([...driving, ...[...jobs.values()].map((j) => j.done)]);
    },
    /** The verify phase drives these; exported for the phase behavior in prs. */
    ctxDrive: (ctx: WorkflowContext) => drive(ctx.space.id),
  };
}
export type VerificationService = ReturnType<typeof createVerification>;
