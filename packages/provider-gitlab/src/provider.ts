/**
 * GitLab as a code host, over its REST API v4 (https://docs.gitlab.com/api/). An experimental
 * integration (ADR 0034): off by default and not checked on release.
 *
 * Strukt's PR is GitLab's merge request (MR). Its number is the MR's `iid`, its checks are the
 * jobs of the MR's head pipeline, and a draft is an MR whose title starts with `Draft:`.
 *
 * Endpoints used, all under `<address>/api/v4`:
 * - `GET /user`: who the token signs in as.
 * - `GET /projects?membership=true`, `GET /projects/:id`: projects you reach, one project.
 * - `GET /projects/:id/merge_requests?source_branch=`: the MR for a branch.
 * - `GET /projects/:id/merge_requests/:iid?include_diverged_commits_count=true`: one MR.
 * - `POST /projects/:id/merge_requests`, `PUT /projects/:id/merge_requests/:iid`: open and change
 *   an MR (title, description, target branch, reviewer_ids).
 * - `GET /projects/:id/merge_requests/:iid/pipelines`, `GET /projects/:id/pipelines/:pid/jobs`:
 *   checks. `POST /projects/:id/jobs/:job_id/retry`: rerun one.
 * - `GET /projects/:id/merge_requests/:iid/reviewers`, `GET .../approvals`: review state.
 * - `GET /projects/:id/merge_requests/:iid/discussions`: comments and line comments.
 * - `GET /projects/:id/merge_requests/:iid/versions`: the diff's SHAs for line comments.
 * - `POST .../draft_notes`, `POST .../draft_notes/bulk_publish` (with `reviewer_state`),
 *   `POST .../approve` (with `sha`): posting a review.
 * - `GET /merge_requests?scope=all&state=opened&reviewer_id=`: MRs waiting for your review.
 * - `GET /users?username=`: a reviewer's id.
 */
import {
  requestJson,
  SECRET_NAMES,
  splitRemote,
  type CheckState,
  type CodeHostCapability,
  type CodeHostProvider,
  type Fetch,
  type HostRepo,
  type PrCheck,
  type PrComment,
  type PrStatus,
  type ProviderManifest,
  type RepoInfo,
  type RepoRef,
  type ReviewRequest,
  type ReviewState,
  type SecretSource,
} from '@strukt/providers';
import { StruktError } from '@strukt/shared';

export const GITLAB_ID = 'gitlab';
/** GitLab's own service. A self-managed server has its own address. */
export const GITLAB_DEFAULT_URL = 'https://gitlab.com';

/**
 * What GitLab's API allows Strukt to do. Left off: creating repos and changing their settings,
 * preview deployments and image uploads (not built yet).
 */
export const GITLAB_CAPABILITIES: readonly CodeHostCapability[] = [
  'repos',
  'prStatus',
  'reviewRequests',
  'createPr',
  'comments',
  'rerunChecks',
  'requestReview',
  'markReady',
  'postReview',
];

export const GITLAB_MANIFEST: ProviderManifest<'code_host'> = {
  kind: 'code_host',
  id: GITLAB_ID,
  displayName: 'GitLab',
  description: 'Code host: projects, merge requests, pipelines and review requests',
  auth: 'api_key',
  authMethods: ['api_key'],
  secret: SECRET_NAMES.gitlabToken,
  tested: false,
  stability: 'experimental',
  settings: {
    type: 'object',
    properties: {
      baseUrl: {
        type: 'string',
        title: 'Address',
        description: 'gitlab.com, or your own GitLab server.',
        default: GITLAB_DEFAULT_URL,
      },
    },
  },
};

export interface GitLabOptions {
  /** Where the personal access token comes from: the Keychain. */
  secrets: SecretSource;
  /** The web address (https://gitlab.com, or a self-managed server), read on each call. */
  baseUrl?: string | (() => string);
  /** The API root. Default: `<baseUrl>/api/v4`. Tests point it at a fake server. */
  apiUrl?: string;
  fetch?: Fetch;
}

/** Hosts a plain http address is allowed for: this Mac only. */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * A GitLab address made plain: `https://` and no trailing slash. An address that isn't https
 * (except on this Mac) is refused, so the token never travels in the clear.
 */
export function gitlabBaseUrl(raw: string | undefined | null): string {
  const text = (raw ?? '').trim() || GITLAB_DEFAULT_URL;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new StruktError('INVALID_INPUT', `${text} isn’t a web address. Use one like https://gitlab.com.`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname)))
    throw new StruktError(
      'INVALID_INPUT',
      'Use an https address for GitLab, so your token is never sent in the clear.',
    );
  if (url.username || url.password || url.search || url.hash)
    throw new StruktError('INVALID_INPUT', 'Give GitLab’s address only, with no sign-in or query in it.');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

interface GlUser {
  id: number;
  username: string;
  bot?: boolean;
}

interface GlPipeline {
  id: number;
  status: string;
  web_url?: string;
  project_id?: number;
}

/** One merge request, as GitLab's merge requests API answers. */
export interface GlMergeRequest {
  iid: number;
  project_id?: number;
  web_url: string;
  title: string;
  description?: string | null;
  state: 'opened' | 'closed' | 'merged' | 'locked';
  draft?: boolean;
  work_in_progress?: boolean;
  source_branch: string;
  target_branch: string;
  sha?: string | null;
  author?: { username: string } | null;
  has_conflicts?: boolean;
  detailed_merge_status?: string | null;
  diverged_commits_count?: number | null;
  /** A string: "1000+" past a thousand. */
  changes_count?: string | null;
  head_pipeline?: GlPipeline | null;
  reviewers?: GlUser[] | null;
  updated_at?: string;
}

/** One CI job, as GitLab's jobs API answers. */
export interface GlJob {
  id: number;
  name: string;
  stage?: string;
  status: string;
  allow_failure?: boolean;
  web_url?: string;
  failure_reason?: string | null;
}

interface GlNote {
  id: number;
  body: string;
  author?: { username: string; bot?: boolean } | null;
  created_at: string;
  system?: boolean;
  position?: {
    old_path?: string | null;
    new_path?: string | null;
    old_line?: number | null;
    new_line?: number | null;
  } | null;
}

interface GlProject {
  id: number;
  path: string;
  path_with_namespace: string;
  namespace?: { full_path: string } | null;
  description?: string | null;
  default_branch?: string | null;
  visibility?: 'private' | 'internal' | 'public';
  web_url: string;
  http_url_to_repo?: string;
  archived?: boolean;
  forked_from_project?: unknown;
  last_activity_at?: string | null;
}

/** The title prefixes GitLab reads as a draft (its docs: `[Draft]`, `Draft:` and `(Draft)`). */
const DRAFT_PREFIX = /^\s*(?:\[draft\]|\(draft\)|draft:)\s*/i;

/** Whether a title marks a draft. */
export const isDraftTitle = (title: string): boolean => DRAFT_PREFIX.test(title);
/** A title that opens as a draft. */
export const draftTitle = (title: string): string => (isDraftTitle(title) ? title : `Draft: ${title}`);
/** A title without its draft prefix: how an MR is marked ready. */
export const readyTitle = (title: string): string => title.replace(DRAFT_PREFIX, '');

/** Job statuses still on their way. */
const RUNNING = new Set([
  'created',
  'pending',
  'preparing',
  'running',
  'scheduled',
  'waiting_for_resource',
  'waiting_for_callback',
]);
/** Failure reasons where the job never really ran: no runner took it, or the runner broke. */
const INFRA_REASONS = new Set([
  'runner_system_failure',
  'stuck_or_timeout_failure',
  'scheduler_failure',
  'runner_unsupported',
  'no_matching_runner',
  'data_integrity_failure',
]);
/** The reason GitLab gives when the namespace's compute minutes ran out. */
const BUDGET_REASONS = new Set(['ci_quota_exceeded']);

/**
 * A pipeline's jobs as Strukt's checks. A failure allowed to fail passes. A skipped job, or a
 * manual one that may be left alone, isn't a check. A cancelled job never really ran.
 */
export function checksOfJobs(jobs: readonly GlJob[]): PrStatus['checks'] {
  // A retried job shows once: its newest run.
  const newest = new Map<string, GlJob>();
  for (const j of jobs) {
    const was = newest.get(j.name);
    if (!was || j.id > was.id) newest.set(j.name, j);
  }
  const items: PrCheck[] = [];
  for (const j of newest.values()) {
    let state: PrCheck['state'];
    let failure: PrCheck['failure'] | undefined;
    if (j.status === 'success') state = 'passing';
    else if (j.status === 'failed') {
      state = j.allow_failure ? 'passing' : 'failing';
      if (state === 'failing' && j.failure_reason) {
        if (BUDGET_REASONS.has(j.failure_reason)) failure = 'budget';
        else if (INFRA_REASONS.has(j.failure_reason)) failure = 'infra';
      }
    } else if (j.status === 'canceled' || j.status === 'canceling') {
      state = 'failing';
      failure = 'infra';
    } else if (j.status === 'skipped') continue;
    else if (j.status === 'manual') {
      if (j.allow_failure !== false) continue;
      state = 'pending';
    } else if (RUNNING.has(j.status)) state = 'pending';
    else continue;
    items.push({
      name: j.name,
      state,
      id: String(j.id),
      ...(j.web_url ? { url: j.web_url } : {}),
      ...(failure ? { failure } : {}),
    });
  }
  const state: CheckState = !items.length
    ? 'none'
    : items.some((i) => i.state === 'failing')
      ? 'failing'
      : items.some((i) => i.state === 'pending')
        ? 'pending'
        : 'passing';
  return { state, items };
}

/** A reviewer's state on GitLab as Strukt's verdict. */
const REVIEWER_STATES: Record<string, ReviewState> = {
  approved: 'approved',
  requested_changes: 'changes_requested',
  unreviewed: 'review_required',
  review_started: 'review_required',
  reviewed: 'none',
  unapproved: 'none',
};

/**
 * Each reviewer's verdict and the MR's, from its reviewers and who approved it. Changes asked by
 * anyone win. Then an approval, unless GitLab says more are needed. Reviewers still to answer
 * leave it waiting.
 */
export function reviewOfMr(
  reviewers: readonly { user?: { username: string } | null; state?: string | null }[],
  approvals: {
    approved_by?: readonly { user?: { username: string } | null }[];
    approvals_left?: number | null;
  } | null,
): { review: ReviewState; reviewers: { login: string; state: ReviewState }[] } {
  const latest = new Map<string, ReviewState>();
  for (const r of reviewers) {
    if (!r.user) continue;
    latest.set(r.user.username, REVIEWER_STATES[r.state ?? ''] ?? 'review_required');
  }
  const approvers = (approvals?.approved_by ?? []).flatMap((a) => (a.user ? [a.user.username] : []));
  for (const login of approvers) if (latest.get(login) !== 'changes_requested') latest.set(login, 'approved');
  const states = [...latest.values()];
  const review: ReviewState = states.includes('changes_requested')
    ? 'changes_requested'
    : approvers.length && !(approvals?.approvals_left && approvals.approvals_left > 0)
      ? 'approved'
      : states.length || (approvals?.approvals_left ?? 0) > 0
        ? 'review_required'
        : 'none';
  return { review, reviewers: [...latest].map(([login, state]) => ({ login, state })) };
}

/** GitLab's merge statuses where it hasn't worked out yet whether the MR merges. */
const STILL_CHECKING = new Set(['unchecked', 'checking', 'preparing', 'approvals_syncing']);

/** An MR with what else was read about it, as Strukt's PR status. */
export function statusOfMr(
  mr: GlMergeRequest,
  checks: PrStatus['checks'],
  review: ReturnType<typeof reviewOfMr>,
): PrStatus {
  const changed = Number(mr.changes_count);
  return {
    number: mr.iid,
    url: mr.web_url,
    title: mr.title,
    // `locked` is an MR GitLab is merging right now: still open until it finishes.
    state: mr.state === 'merged' ? 'merged' : mr.state === 'closed' ? 'closed' : 'open',
    draft: Boolean(mr.draft ?? mr.work_in_progress),
    head: mr.source_branch,
    base: mr.target_branch,
    checks,
    review: review.review,
    reviewers: review.reviewers,
    mergeable:
      mr.state !== 'opened' || STILL_CHECKING.has(mr.detailed_merge_status ?? '')
        ? null
        : typeof mr.has_conflicts === 'boolean'
          ? !mr.has_conflicts
          : null,
    body: mr.description ?? '',
    ...(mr.sha ? { headSha: mr.sha } : {}),
    ...(mr.author ? { author: mr.author.username } : {}),
    ...(Number.isInteger(changed) && String(changed) === mr.changes_count ? { changedFiles: changed } : {}),
    ...(typeof mr.diverged_commits_count === 'number' ? { behindBy: mr.diverged_commits_count } : {}),
  };
}

/**
 * The message in a GitLab error answer: `{message: "…"}`, `{message: ["…"]}`, a field map like
 * `{message: {title: ["can't be blank"]}}`, or `{error, error_description}`.
 */
export function gitlabMessage(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const b = body as { message?: unknown; error?: unknown; error_description?: unknown };
  const flat = (v: unknown): string[] =>
    typeof v === 'string'
      ? [v]
      : Array.isArray(v)
        ? v.flatMap(flat)
        : v && typeof v === 'object'
          ? Object.entries(v).flatMap(([k, x]) => flat(x).map((m) => `${k} ${m}`))
          : [];
  const said = [...flat(b.message), ...flat(b.error_description ?? b.error)];
  const text = said
    .map((s) => s.trim())
    .filter(Boolean)
    .join(', ');
  return text ? text.replace(/\.$/, '') : undefined;
}

/**
 * What GitLab's failures mean from your side: a token it doesn't take or that lacks the `api`
 * scope, a project the token can't see (GitLab answers 404 for those too), a change it refused
 * and one that raced another. Rate limits (429) are left to the shared reading.
 */
export function explainGitLab(failure: {
  status: number;
  headers: Headers;
  detail: string | undefined;
  body: unknown;
}): StruktError | undefined {
  const { status, body } = failure;
  const said = gitlabMessage(body);
  const tail = said ? ` GitLab said: ${said}.` : '';
  if (status === 401)
    return new StruktError(
      'UNAUTHORIZED',
      'GitLab didn’t accept the token. Make a personal access token with the api scope, then connect again.',
    );
  if (status === 403 && /insufficient_scope/i.test(JSON.stringify(body ?? '')))
    return new StruktError(
      'UNAUTHORIZED',
      'Your GitLab token is missing the api scope. Make a token with it, then connect again.',
    );
  if (status === 403)
    return new StruktError(
      'UNAUTHORIZED',
      `GitLab refused: your role in this project doesn’t allow it. Nothing was changed.${tail}`,
    );
  if (status === 404)
    return new StruktError(
      'NOT_FOUND',
      'GitLab has nothing there that your token can see. Check the project still exists at that path, and that your token reaches it.',
    );
  if (status === 409)
    return new StruktError(
      'CONFLICT',
      `GitLab refused because something changed first. Nothing was changed.${tail}`,
    );
  if (status === 400 || status === 405 || status === 422)
    return new StruktError('INVALID_INPUT', `GitLab refused the change. Nothing was changed.${tail}`);
  return undefined;
}

/** Pages of 100 read for a list: enough for any MR a person reads. */
const LIST_PAGES = 10;
/** Pages of 100 projects read for Add a project. */
const REPO_PAGES = 5;

/** Bots GitLab makes for project and group tokens are named `project_12_bot_…` or `group_3_bot_…`. */
const BOT_NAME = /^(project|group)_\d+_bot_|\[bot\]$|^ghost$/i;

/** GitLab as a code host, over its REST API v4. */
export function createGitLabProvider(options: GitLabOptions): CodeHostProvider {
  const base = () =>
    gitlabBaseUrl(typeof options.baseUrl === 'function' ? options.baseUrl() : options.baseUrl);
  const api = () => (options.apiUrl ?? `${base()}/api/v4`).replace(/\/$/, '');

  async function token(): Promise<string> {
    const t = await options.secrets.get(SECRET_NAMES.gitlabToken);
    if (!t)
      throw new StruktError(
        'UNAUTHORIZED',
        'GitLab isn’t connected. Add a personal access token in Settings › Connections › Experimental integrations.',
      );
    return t;
  }

  async function send<T>(
    path: string,
    method: 'GET' | 'POST' | 'PUT' = 'GET',
    body?: unknown,
  ): Promise<{ data: T; headers: Headers }> {
    return requestJson<T>({
      fetch: options.fetch,
      service: 'GitLab',
      url: `${api()}${path}`,
      method,
      explain: explainGitLab,
      ...(body === undefined ? {} : { body }),
      // A keyed request never follows a redirect: the token stays with the address you gave.
      headers: { 'private-token': await token() },
    });
  }
  const call = async <T>(path: string, method: 'GET' | 'POST' | 'PUT' = 'GET', body?: unknown) =>
    (await send<T>(path, method, body)).data;

  /** Every page of 100 of a list, up to `max`, following GitLab's `x-next-page`. */
  async function pages<I>(path: string, max = LIST_PAGES): Promise<I[]> {
    const out: I[] = [];
    const join = path.includes('?') ? '&' : '?';
    let page = '1';
    for (let n = 0; n < max && page; n++) {
      const { data, headers } = await send<I[]>(`${path}${join}per_page=100&page=${page}`);
      const list = Array.isArray(data) ? data : [];
      out.push(...list);
      const next = headers.get('x-next-page')?.trim() ?? '';
      // Past 10,000 rows GitLab may leave the header out: a full page means there may be more.
      page =
        next || (headers.get('x-next-page') === null && list.length === 100 ? String(Number(page) + 1) : '');
    }
    return out;
  }

  const project = (r: RepoRef) => encodeURIComponent(`${r.owner}/${r.name}`);
  const mrPath = (r: RepoRef, iid: number) => `/projects/${project(r)}/merge_requests/${iid}`;

  /** The web host and the path the server lives under (`/gitlab`), for remotes and links. */
  function where(): { host: string; prefix: string; origin: string } {
    const url = new URL(base());
    return { host: url.hostname.toLowerCase(), prefix: url.pathname.replace(/\/+$/, ''), origin: base() };
  }

  /** owner/name from a project path (`group/sub/project`): the last part is the name. */
  function refOf(path: string): RepoRef | null {
    const parts = path.split('/').filter(Boolean);
    if (parts.length < 2 || parts.includes('-')) return null;
    return { host: GITLAB_ID, owner: parts.slice(0, -1).join('/'), name: parts.at(-1)! };
  }

  async function checksFor(repo: RepoRef, mr: GlMergeRequest): Promise<PrStatus['checks']> {
    let pipeline = mr.head_pipeline ?? null;
    if (!pipeline) {
      const list = await call<GlPipeline[]>(`${mrPath(repo, mr.iid)}/pipelines?per_page=1`).catch(
        () => [] as GlPipeline[],
      );
      pipeline = list[0] ?? null;
    }
    if (!pipeline) return { state: 'none', items: [] };
    // A fork's MR can run its pipeline in another project: read the jobs where it ran.
    const where = pipeline.project_id !== undefined ? String(pipeline.project_id) : project(repo);
    return checksOfJobs(await pages<GlJob>(`/projects/${where}/pipelines/${pipeline.id}/jobs`));
  }

  async function status(repo: RepoRef, iid: number): Promise<PrStatus> {
    const mr = await call<GlMergeRequest>(`${mrPath(repo, iid)}?include_diverged_commits_count=true`);
    const [checks, reviewers, approvals] = await Promise.all([
      checksFor(repo, mr),
      // Older servers have neither: the MR then reads as waiting on nobody.
      call<{ user?: { username: string } | null; state?: string | null }[]>(
        `${mrPath(repo, iid)}/reviewers`,
      ).catch(() => (mr.reviewers ?? []).map((u) => ({ user: u, state: 'unreviewed' }))),
      call<{ approved_by?: { user?: { username: string } | null }[]; approvals_left?: number | null }>(
        `${mrPath(repo, iid)}/approvals`,
      ).catch(() => null),
    ]);
    return statusOfMr(mr, checks, reviewOfMr(reviewers, approvals));
  }

  function parsePrUrl(url: string): { repo: RepoRef; number: number } | null {
    const m = url
      .trim()
      .match(/^https?:\/\/([^/]+)(\/.+?)\/-\/merge_requests\/(\d+)(?:\/[a-z]*)?\/?(?:[#?].*)?$/i);
    if (!m) return null;
    const { host, prefix } = where();
    let hostOnly: string;
    try {
      hostOnly = new URL(`https://${m[1]!}`).hostname.toLowerCase();
    } catch {
      return null;
    }
    if (hostOnly !== host) return null;
    let path = m[2]!;
    if (prefix) {
      if (!path.startsWith(`${prefix}/`)) return null;
      path = path.slice(prefix.length);
    }
    const repo = refOf(decodeURIComponent(path));
    return repo ? { repo, number: Number(m[3]) } : null;
  }

  return {
    id: GITLAB_ID,
    displayName: 'GitLab',
    capabilities: new Set(GITLAB_CAPABILITIES),
    async whoami() {
      return { name: (await call<GlUser>('/user')).username };
    },
    parseRemote(remoteUrl) {
      let found: ReturnType<typeof where>;
      try {
        found = where();
      } catch {
        return null;
      }
      const parts = splitRemote(remoteUrl);
      if (!parts || parts.host !== found.host) return null;
      let path = parts.path;
      // An https remote of a server under a path (`https://example.com/gitlab/group/app.git`).
      if (found.prefix && /^https?:\/\//i.test(remoteUrl.trim())) {
        const prefix = found.prefix.slice(1);
        if (!path.startsWith(`${prefix}/`)) return null;
        path = path.slice(prefix.length + 1);
      }
      return refOf(path);
    },
    async repoInfo(repo) {
      const p = await call<GlProject>(`/projects/${project(repo)}`);
      const ref = refOf(p.path_with_namespace) ?? repo;
      return {
        host: GITLAB_ID,
        owner: p.namespace?.full_path ?? ref.owner,
        name: p.path,
        defaultBranch: p.default_branch ?? 'main',
        private: p.visibility !== 'public',
        url: p.web_url,
        ...(p.http_url_to_repo ? { cloneUrl: p.http_url_to_repo } : {}),
      } satisfies RepoInfo;
    },
    async prForBranch(repo, branch) {
      const list = await call<GlMergeRequest[]>(
        `/projects/${project(repo)}/merge_requests?state=all&order_by=updated_at&per_page=20&source_branch=${encodeURIComponent(branch)}`,
      );
      const mine = list.filter((m) => m.source_branch === branch);
      const pick = mine.find((m) => m.state === 'opened') ?? mine[0];
      return pick ? status(repo, pick.iid) : null;
    },
    prStatus: (repo, number) => status(repo, number),
    async createDraftPr(repo, pr) {
      // Always a draft: GitLab reads the title's `Draft:` prefix. Marking it ready is yours.
      const made = await call<GlMergeRequest>(`/projects/${project(repo)}/merge_requests`, 'POST', {
        source_branch: pr.head,
        target_branch: pr.base,
        title: draftTitle(pr.title),
        description: pr.body,
      });
      return status(repo, made.iid);
    },
    async updatePr(repo, number, patch) {
      const body: Record<string, string> = {};
      if (patch.title !== undefined) {
        // A new title keeps a draft a draft: only Mark ready takes the prefix off.
        const now = await call<GlMergeRequest>(mrPath(repo, number));
        body.title = (now.draft ?? now.work_in_progress) ? draftTitle(patch.title) : patch.title;
      }
      if (patch.body !== undefined) body.description = patch.body;
      // Retargeting is a new target branch.
      if (patch.base !== undefined) body.target_branch = patch.base;
      if (Object.keys(body).length) await call(mrPath(repo, number), 'PUT', body);
      return status(repo, number);
    },
    async listPrComments(repo, number) {
      const discussions = await pages<{ id: string; notes?: GlNote[] }>(
        `${mrPath(repo, number)}/discussions`,
      );
      const out: PrComment[] = [];
      for (const d of discussions) {
        const notes = (d.notes ?? []).filter((n) => !n.system);
        const first = notes[0];
        for (const n of notes) {
          const p = n.position;
          const onNew = typeof p?.new_line === 'number';
          const onOld = !onNew && typeof p?.old_line === 'number';
          const path = onNew ? p?.new_path : onOld ? p?.old_path : (p?.new_path ?? p?.old_path);
          out.push({
            id: String(n.id),
            author: n.author?.username ?? 'unknown',
            bot: n.author?.bot === true || BOT_NAME.test(n.author?.username ?? ''),
            body: n.body,
            ...(path ? { path } : {}),
            ...(onNew ? { line: p!.new_line!, side: 'new' as const } : {}),
            ...(onOld ? { line: p!.old_line!, side: 'old' as const } : {}),
            ...(first && n !== first ? { replyTo: String(first.id) } : {}),
            createdAt: new Date(n.created_at),
          });
        }
      }
      return out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    },
    async rerunChecks(repo, checks) {
      for (const c of checks)
        if (c.id && /^\d+$/.test(c.id))
          await call(`/projects/${project(repo)}/jobs/${c.id}/retry`, 'POST', {});
    },
    async requestReview(repo, number, reviewers) {
      // GitLab sets reviewers by user id: look each one up, and keep the reviewers already asked.
      const mr = await call<GlMergeRequest>(mrPath(repo, number));
      const ids = new Set((mr.reviewers ?? []).map((u) => u.id));
      for (const login of reviewers) {
        const found = await call<GlUser[]>(`/users?username=${encodeURIComponent(login)}`);
        const user = found.find((u) => u.username.toLowerCase() === login.toLowerCase());
        if (!user)
          throw new StruktError('NOT_FOUND', `GitLab has no user called ${login}. Nobody was asked.`);
        ids.add(user.id);
      }
      await call(mrPath(repo, number), 'PUT', { reviewer_ids: [...ids] });
    },
    async markReady(repo, number) {
      const mr = await call<GlMergeRequest>(mrPath(repo, number));
      if (!(mr.draft ?? mr.work_in_progress)) return;
      // GitLab's docs: taking the draft prefix off the title marks it ready.
      const done = await call<GlMergeRequest>(mrPath(repo, number), 'PUT', { title: readyTitle(mr.title) });
      if (done.draft ?? done.work_in_progress)
        throw new StruktError(
          'UNAVAILABLE',
          'GitLab answered, but the merge request is still a draft. Check it on GitLab, then try again.',
        );
    },
    parsePrUrl,
    // GitLab keeps every MR's head here, forks included.
    prHeadRef: (number) => `refs/merge-requests/${number}/head`,
    async postReview(repo, number, review) {
      // Only ever reached from your confirmed Post review. Strukt never approves by itself.
      const mr = await call<GlMergeRequest>(mrPath(repo, number));
      if (review.commitSha && mr.sha && mr.sha !== review.commitSha)
        throw new StruktError(
          'CONFLICT',
          'The merge request has new commits since you reviewed it. Nothing was posted. Review the new changes first.',
        );
      if (review.comments.length) {
        // Line comments need the diff's three SHAs, from its newest version.
        const [version] = await call<
          { head_commit_sha: string; base_commit_sha: string; start_commit_sha: string }[]
        >(`${mrPath(repo, number)}/versions`);
        if (!version)
          throw new StruktError(
            'UNAVAILABLE',
            'GitLab hasn’t worked out the merge request’s changes yet. Nothing was posted. Try again in a moment.',
          );
        for (const c of review.comments)
          await call(`${mrPath(repo, number)}/draft_notes`, 'POST', {
            note: c.body,
            position: {
              position_type: 'text',
              base_sha: version.base_commit_sha,
              head_sha: version.head_commit_sha,
              start_sha: version.start_commit_sha,
              old_path: c.path,
              new_path: c.path,
              ...(c.side === 'old' ? { old_line: c.line } : { new_line: c.line }),
            },
          });
      }
      // Publishing posts the line comments and the summary together, as one review. Asking for
      // changes is a reviewer state: GitLab sets `reviewed` instead where it doesn't allow it.
      const state = review.event === 'request_changes' ? { reviewer_state: 'requested_changes' } : {};
      if (review.comments.length || review.body || review.event === 'request_changes')
        await call(`${mrPath(repo, number)}/draft_notes/bulk_publish`, 'POST', {
          ...(review.body ? { note: review.body } : {}),
          ...state,
        });
      if (review.event === 'approve')
        await call(
          `${mrPath(repo, number)}/approve`,
          'POST',
          review.commitSha ? { sha: review.commitSha } : {},
        );
      return { id: `${number}@${(review.commitSha || mr.sha || '').slice(0, 12)}`, url: mr.web_url };
    },
    async listRepos() {
      const list = await pages<GlProject>(
        '/projects?membership=true&archived=false&order_by=last_activity_at&sort=desc',
        REPO_PAGES,
      );
      return list.flatMap((p): HostRepo[] => {
        const ref = refOf(p.path_with_namespace);
        if (!ref) return [];
        const at = Date.parse(p.last_activity_at ?? '');
        return [
          {
            host: GITLAB_ID,
            owner: p.namespace?.full_path ?? ref.owner,
            name: p.path,
            description: p.description || null,
            private: p.visibility !== 'public',
            fork: Boolean(p.forked_from_project),
            archived: Boolean(p.archived),
            url: p.web_url,
            defaultBranch: p.default_branch ?? 'main',
            updatedAt: Number.isFinite(at) ? at : null,
          },
        ];
      });
    },
    cloneUrl(repo) {
      const path = `${repo.owner.split('/').map(encodeURIComponent).join('/')}/${encodeURIComponent(repo.name)}.git`;
      return `${base()}/${path}`;
    },
    async gitAuth() {
      // GitLab takes a personal access token as the password over https, with any user name.
      const t = await options.secrets.get(SECRET_NAMES.gitlabToken);
      return t ? { username: 'oauth2', password: t } : null;
    },
    async listReviewRequests() {
      const me = await call<GlUser>('/user');
      const list = await pages<GlMergeRequest>(
        `/merge_requests?scope=all&state=opened&reviewer_id=${me.id}&order_by=updated_at`,
        2,
      );
      return list.flatMap((m): ReviewRequest[] => {
        const found = parsePrUrl(m.web_url);
        if (!found) return [];
        return [
          {
            repo: found.repo,
            number: m.iid,
            url: m.web_url,
            title: m.title,
            author: m.author?.username ?? 'unknown',
            draft: Boolean(m.draft ?? m.work_in_progress),
            head: m.source_branch,
            base: m.target_branch,
            updatedAt: new Date(m.updated_at ?? Date.now()),
          },
        ];
      });
    },
  };
}
