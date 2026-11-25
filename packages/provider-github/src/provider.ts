import {
  requestJson,
  SECRET_NAMES,
  splitRemote,
  type CheckState,
  type CodeHostProvider,
  type Fetch,
  type PrCheck,
  type PrComment,
  type HostRepo,
  type PrStatus,
  type ProviderManifest,
  type RepoChange,
  type RepoInfo,
  type RepoRef,
  type ReviewState,
  type SecretSource,
} from '@strukt/providers';
import { githubHostOf, StruktError, type PreviewSeen } from '@strukt/shared';
import { isSshRemote, sshHostResolver, type SshHostResolver } from './sshAlias';

export const GITHUB_ID = 'github';

export const GITHUB_MANIFEST: ProviderManifest<'code_host'> = {
  kind: 'code_host',
  id: GITHUB_ID,
  displayName: 'GitHub',
  description: 'Code host: repos, PRs, checks and review requests',
  auth: 'cli',
  authMethods: ['cli', 'api_key', 'device'],
  secret: SECRET_NAMES.githubToken,
  tested: true,
  settings: {
    type: 'object',
    properties: {
      syncReviews: {
        type: 'boolean',
        title: 'Sync review requests',
        description: 'Lists PRs waiting for your review in Code Review.',
        default: true,
      },
      deviceClientId: {
        type: 'string',
        title: 'OAuth app client id',
        description: 'Only needed to sign in with a code instead of the GitHub CLI or a token.',
      },
    },
  },
};

export interface GitHubOptions {
  /** Where the token comes from: the Keychain first, then the GitHub CLI's login. */
  secrets: SecretSource;
  /** The API root (https://api.github.com; tests point it at a fake server). */
  apiUrl?: string;
  /** The web host remotes point at. */
  host?: string;
  fetch?: Fetch;
  /** Resolves SSH host aliases in remotes. Default: `ssh -G`, cached. */
  sshHost?: SshHostResolver;
  /**
   * The git protocol for remotes Strukt makes (clones and new repos). Default: https. The app
   * passes the GitHub CLI's setting (`ghGitProtocol`).
   */
  gitProtocol?: () => Promise<'ssh' | 'https'>;
}

let defaultSshResolver: SshHostResolver | undefined;
/** One cache for every GitHub provider in the process. */
const sharedSshResolver = () => (defaultSshResolver ??= sshHostResolver());

interface GhPull {
  number: number;
  html_url: string;
  title: string;
  state: 'open' | 'closed';
  draft?: boolean;
  merged_at: string | null;
  mergeable?: boolean | null;
  head: { ref: string; sha: string };
  base: { ref: string };
  body?: string | null;
  node_id?: string;
  user?: { login: string } | null;
  additions?: number;
  deletions?: number;
  changed_files?: number;
}
interface GhCheckRun {
  id?: number;
  name: string;
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending';
  conclusion: string | null;
  html_url?: string;
  output?: { title?: string | null; summary?: string | null };
}
/** One commit status (the older statuses API many CI services and bots still post to). */
interface GhStatus {
  context: string;
  state: 'error' | 'failure' | 'pending' | 'success';
  target_url?: string | null;
}
interface GhComment {
  id: number;
  user: { login: string; type?: string } | null;
  body: string;
  created_at: string;
  path?: string;
  line?: number | null;
  side?: 'LEFT' | 'RIGHT';
  in_reply_to_id?: number;
}

/** GitHub's review events for Strukt's verdicts. */
const EVENTS = { approve: 'APPROVE', request_changes: 'REQUEST_CHANGES', comment: 'COMMENT' } as const;
interface GhReview {
  user: { login: string } | null;
  state: string;
  submitted_at?: string;
}

interface GhDeployment {
  id: number;
  sha: string;
  ref: string;
  environment?: string;
  production_environment?: boolean;
  created_at: string;
}

interface GhDeploymentStatus {
  state: 'error' | 'failure' | 'inactive' | 'in_progress' | 'queued' | 'pending' | 'success';
  environment_url?: string | null;
  created_at: string;
}

/**
 * The preview a list of deployments (newest first) and each one's newest status show: the
 * newest that went out with a URL, else one still building, else one that failed. Production
 * deployments and ones a newer deploy replaced (`inactive`) don't count.
 */
export function previewOf(
  found: readonly { deployment: GhDeployment; status: GhDeploymentStatus | undefined }[],
): PreviewSeen | null {
  const previews = found.filter(
    (f) => !f.deployment.production_environment && f.status?.state !== 'inactive',
  );
  const ready = previews.find((f) => f.status?.state === 'success' && f.status.environment_url);
  if (ready)
    return {
      url: ready.status!.environment_url!,
      state: 'ready',
      sha: ready.deployment.sha,
      deployedAt: Date.parse(ready.status!.created_at),
    };
  const building = previews.find(
    (f) => !f.status || ['queued', 'pending', 'in_progress'].includes(f.status.state),
  );
  if (building)
    return { url: building.status?.environment_url ?? '', state: 'building', sha: building.deployment.sha };
  const failed = previews.find((f) => f.status?.state === 'failure' || f.status?.state === 'error');
  if (failed)
    return { url: failed.status?.environment_url ?? '', state: 'failed', sha: failed.deployment.sha };
  return null;
}

const FAILING = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure']);
/** Conclusions where the job never really ran. */
const INFRA = new Set(['startup_failure', 'cancelled']);
/** What GitHub says when an account's Actions minutes or spending limit ran out. */
const BUDGET = /spending limit|payments have failed|billing|minutes (have been )?(exhausted|used up)/i;

export function checksOf(
  runs: readonly GhCheckRun[],
  statuses: readonly GhStatus[] = [],
): PrStatus['checks'] {
  const fromRuns: PrCheck[] = runs.map((r) => {
    const state =
      r.status !== 'completed' ? 'pending' : FAILING.has(r.conclusion ?? '') ? 'failing' : 'passing';
    const text = `${r.output?.title ?? ''} ${r.output?.summary ?? ''}`;
    const failure =
      state !== 'failing'
        ? undefined
        : BUDGET.test(text)
          ? 'budget'
          : INFRA.has(r.conclusion ?? '')
            ? 'infra'
            : undefined;
    return {
      name: r.name,
      state,
      ...(r.html_url ? { url: r.html_url } : {}),
      ...(r.id !== undefined ? { id: String(r.id) } : {}),
      ...(failure ? { failure } : {}),
    } satisfies PrCheck;
  });
  // Commit statuses have no id to rerun them with. One named like a check run is the same check.
  const names = new Set(fromRuns.map((r) => r.name));
  const fromStatuses: PrCheck[] = statuses
    .filter((st) => !names.has(st.context))
    .map((st) => ({
      name: st.context,
      state: st.state === 'success' ? 'passing' : st.state === 'pending' ? 'pending' : 'failing',
      ...(st.target_url ? { url: st.target_url } : {}),
    }));
  const items = [...fromRuns, ...fromStatuses];
  const state: CheckState = !items.length
    ? 'none'
    : items.some((i) => i.state === 'failing')
      ? 'failing'
      : items.some((i) => i.state === 'pending')
        ? 'pending'
        : 'passing';
  return { state, items };
}

/** The latest review of each reviewer decides: any changes asked wins, then approvals. */
export function reviewOf(reviews: readonly GhReview[]): ReviewState {
  const latest = new Map<string, string>();
  for (const r of reviews) {
    if (!r.user || !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) continue;
    latest.set(r.user.login, r.state);
  }
  const states = [...latest.values()];
  if (states.includes('CHANGES_REQUESTED')) return 'changes_requested';
  if (states.includes('APPROVED')) return 'approved';
  return reviews.length ? 'review_required' : 'none';
}

/**
 * GitHub's own review decision (GraphQL `reviewDecision`), which counts the approvals the
 * branch's rules ask for and code owners. Null when the repo has no review rules: the reviews
 * then decide (`reviewOf`).
 */
export function reviewDecisionOf(decision: string | null | undefined): ReviewState | null {
  if (decision === 'APPROVED') return 'approved';
  if (decision === 'CHANGES_REQUESTED') return 'changes_requested';
  if (decision === 'REVIEW_REQUIRED') return 'review_required';
  return null;
}

/** Each reviewer's latest verdict. */
export function reviewersOf(reviews: readonly GhReview[]): { login: string; state: ReviewState }[] {
  const latest = new Map<string, ReviewState>();
  for (const r of reviews) {
    if (!r.user) continue;
    const state: ReviewState | undefined =
      r.state === 'APPROVED'
        ? 'approved'
        : r.state === 'CHANGES_REQUESTED'
          ? 'changes_requested'
          : r.state === 'DISMISSED'
            ? 'review_required'
            : undefined;
    if (state) latest.set(r.user.login, state);
    else if (!latest.has(r.user.login)) latest.set(r.user.login, 'none');
  }
  return [...latest].map(([login, state]) => ({ login, state }));
}

interface GhRepo {
  name: string;
  owner: { login: string };
  description?: string | null;
  private: boolean;
  fork?: boolean;
  archived?: boolean;
  html_url: string;
  clone_url?: string;
  default_branch?: string;
  pushed_at?: string | null;
  updated_at?: string | null;
}

/** Pages of 100 repos read for Add a project. */
const REPO_PAGES = 5;

const hostRepoOf = (r: GhRepo): HostRepo => {
  const at = Date.parse(r.pushed_at ?? r.updated_at ?? '');
  return {
    host: GITHUB_ID,
    owner: r.owner.login,
    name: r.name,
    description: r.description ?? null,
    private: r.private,
    fork: Boolean(r.fork),
    archived: Boolean(r.archived),
    url: r.html_url,
    defaultBranch: r.default_branch ?? 'main',
    updatedAt: Number.isFinite(at) ? at : null,
  };
};

const repoInfoOf = (r: GhRepo): RepoInfo => ({
  host: GITHUB_ID,
  owner: r.owner.login,
  name: r.name,
  defaultBranch: r.default_branch ?? 'main',
  private: r.private,
  url: r.html_url,
  ...(r.clone_url ? { cloneUrl: r.clone_url } : {}),
});

type Call = <T>(
  path: string,
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  body?: unknown,
) => Promise<T>;

/** One repo setting, as GitHub's REST API sets it. */
export async function applyChange(call: Call, base: string, change: RepoChange): Promise<void> {
  switch (change.kind) {
    case 'description':
      await call(base, 'PATCH', { description: change.description });
      await call(`${base}/topics`, 'PUT', { names: change.topics.map((t) => t.toLowerCase()) });
      return;
    case 'mergeOptions':
      await call(base, 'PATCH', {
        allow_squash_merge: change.squash,
        allow_merge_commit: change.merge,
        allow_rebase_merge: change.rebase,
        delete_branch_on_merge: change.deleteBranchOnMerge,
      });
      return;
    case 'visibility':
      await call(base, 'PATCH', { private: change.private });
      return;
    case 'protectBranch':
      await call(`${base}/branches/${encodeURIComponent(change.branch)}/protection`, 'PUT', {
        required_status_checks: null,
        enforce_admins: false,
        required_pull_request_reviews:
          change.approvals > 0 ? { required_approving_review_count: change.approvals } : null,
        restrictions: null,
        allow_force_pushes: false,
        allow_deletions: false,
      });
      return;
    case 'labels':
      for (const l of change.labels) {
        const body = { name: l.name, color: l.color.replace(/^#/, ''), description: l.description ?? '' };
        // A label that exists is updated instead.
        await call(`${base}/labels`, 'POST', body).catch(async (e: unknown) => {
          // GitHub answers 422 for a name that is taken.
          if (!(e instanceof StruktError) || e.code !== 'INVALID_INPUT') throw e;
          await call(`${base}/labels/${encodeURIComponent(l.name)}`, 'PATCH', body);
        });
      }
      return;
    case 'collaborator':
      await call(`${base}/collaborators/${encodeURIComponent(change.login)}`, 'PUT', {
        permission: change.permission,
      });
      return;
  }
}

/**
 * What GitHub's failures mean from your side, where it says more than a status code: an
 * organization that wants the token approved for its SSO, a token missing a scope, a repo your
 * sign-in can't see (GitHub answers 404 for those too) and a change it refused.
 */
export function explainGitHub(failure: {
  status: number;
  headers: Headers;
  detail: string | undefined;
}): StruktError | undefined {
  const { status, headers, detail } = failure;
  const sso = headers.get('x-github-sso');
  if (status === 403 && sso) {
    const url = /url=(\S+)/.exec(sso)?.[1];
    return new StruktError(
      'UNAUTHORIZED',
      `The organization uses single sign-on, and your GitHub sign-in isn’t approved for it yet. ${url ? `Approve it at ${url}, then try again.` : 'Approve it in GitHub › Settings › Applications, then try again.'}`,
    );
  }
  const needed = headers.get('x-accepted-oauth-scopes');
  const has = headers.get('x-oauth-scopes');
  if (status === 403 && needed && has !== null && headers.get('x-ratelimit-remaining') !== '0') {
    const missing = needed
      .split(',')
      .map((x) => x.trim())
      .filter(
        (x) =>
          x &&
          !has
            .split(',')
            .map((y) => y.trim())
            .includes(x),
      );
    if (missing.length)
      return new StruktError(
        'UNAUTHORIZED',
        `Your GitHub token is missing the ${missing.join(', ')} scope. Make a token with it, or sign in with the GitHub CLI (gh auth login), then connect again.`,
      );
  }
  if (status === 403 && detail && /resource not accessible|must have (push|admin)/i.test(detail))
    return new StruktError(
      'UNAUTHORIZED',
      `GitHub refused: your sign-in can read this repo but not change it. Ask for write access, or use a token that has it.`,
    );
  if (status === 404)
    return new StruktError(
      'NOT_FOUND',
      'GitHub has nothing there that your sign-in can see. Check the repo still exists under that name, and that your token or GitHub CLI login reaches it.',
    );
  if (status === 422)
    return new StruktError(
      'INVALID_INPUT',
      `GitHub refused the change${detail ? `: ${detail}` : ''}. Nothing was changed.`,
    );
  return undefined;
}

/** One entry of a GraphQL answer's `errors`. */
interface GqlError {
  type?: string;
  message?: string;
}

/**
 * What a GraphQL answer's `errors` mean from your side. GitHub answers GraphQL failures with
 * HTTP 200, so a refused mutation only shows here. `doing` names what was asked ("mark the PR
 * ready"); the message says nothing changed.
 */
export function explainGraphqlErrors(errors: readonly GqlError[], doing: string): StruktError {
  const first = errors[0] ?? {};
  const type = (first.type ?? '').toUpperCase();
  const said = first.message?.trim();
  const tail = said ? ` GitHub said: ${said.replace(/\.$/, '')}.` : '';
  if (type === 'RATE_LIMITED' || type === 'RATE_LIMIT' || /rate limit/i.test(said ?? ''))
    return new StruktError(
      'UNAVAILABLE',
      `GitHub's rate limit is used up, so it didn't ${doing}. Nothing was changed. Try again in a few minutes.`,
      { details: { graphql: type || 'RATE_LIMITED' } },
    );
  if (type === 'FORBIDDEN' || type === 'INSUFFICIENT_SCOPES')
    return new StruktError(
      'UNAUTHORIZED',
      `GitHub refused to ${doing}: your sign-in can't change this PR. Nothing was changed.${tail}`,
      { details: { graphql: type } },
    );
  if (type === 'NOT_FOUND')
    return new StruktError(
      'NOT_FOUND',
      `GitHub couldn't find the PR to ${doing}. Nothing was changed.${tail}`,
      {
        details: { graphql: type },
      },
    );
  return new StruktError('UNAVAILABLE', `GitHub didn't ${doing}. Nothing was changed.${tail}`, {
    details: { graphql: type || 'ERROR' },
  });
}

/**
 * The GraphQL endpoint beside a REST root: `api.github.com/graphql`, or `/api/graphql` on a
 * GitHub Enterprise server whose REST root is `/api/v3`.
 */
export function graphqlUrlOf(api: string): string {
  return /\/api\/v3$/.test(api) ? `${api.slice(0, -'/v3'.length)}/graphql` : `${api}/graphql`;
}

/** Pages of 100 checks, statuses or reviews read per PR. */
const LIST_PAGES = 10;

/** Pages of 100 comments read per PR: enough for any PR a person reads. */
const COMMENT_PAGES = 10;

/** GitHub as a code host, over its REST API. */
export function createGitHubProvider(options: GitHubOptions): CodeHostProvider {
  const api = (options.apiUrl ?? 'https://api.github.com').replace(/\/$/, '');
  // The web host follows the API root, so a GitHub Enterprise server's remotes are recognized.
  const host = (options.host ?? githubHostOf(options.apiUrl)).toLowerCase();
  const resolveSshHost = options.sshHost ?? sharedSshResolver();

  async function call<T>(
    path: string,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET',
    body?: unknown,
  ): Promise<T> {
    const token = await options.secrets.get(SECRET_NAMES.githubToken);
    if (!token)
      throw new StruktError(
        'UNAUTHORIZED',
        'GitHub isn’t connected. Sign in with the GitHub CLI (gh auth login) or add a token in Settings › Connections.',
      );
    const { data } = await requestJson<T>({
      fetch: options.fetch,
      service: 'GitHub',
      url: `${api}${path}`,
      method,
      explain: explainGitHub,
      ...(body === undefined ? {} : { body }),
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    return data;
  }
  /**
   * A GraphQL call. GitHub answers its failures with HTTP 200 and an `errors` list, so they are
   * read here and thrown, never taken for success.
   */
  async function graphql<T>(query: string, variables: Record<string, unknown>, doing: string): Promise<T> {
    const token = await options.secrets.get(SECRET_NAMES.githubToken);
    if (!token)
      throw new StruktError(
        'UNAUTHORIZED',
        'GitHub isn’t connected. Sign in with the GitHub CLI (gh auth login) or add a token in Settings › Connections.',
      );
    const { data } = await requestJson<{ data?: T | null; errors?: GqlError[] } | undefined>({
      fetch: options.fetch,
      service: 'GitHub',
      url: graphqlUrlOf(api),
      method: 'POST',
      explain: explainGitHub,
      body: { query, variables },
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    if (data?.errors?.length) throw explainGraphqlErrors(data.errors, doing);
    if (!data?.data)
      throw new StruktError(
        'UNAVAILABLE',
        `GitHub sent an empty answer, so it may not ${doing}. Check the PR on GitHub.`,
      );
    return data.data;
  }
  /** Every page of 100 of a list, up to `LIST_PAGES`; `items` reads one page's list. */
  async function pages<P, I>(path: string, items: (page: P) => I[]): Promise<I[]> {
    const out: I[] = [];
    for (let page = 1; page <= LIST_PAGES; page++) {
      const found = items(await call<P>(`${path}?per_page=100&page=${page}`));
      out.push(...found);
      if (found.length < 100) break;
    }
    return out;
  }
  const slug = (r: RepoRef) => `${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`;

  async function status(repo: RepoRef, pull: GhPull): Promise<PrStatus> {
    const full = await call<GhPull & { mergeable_state?: string }>(
      `/repos/${slug(repo)}/pulls/${pull.number}`,
    );
    const commit = `/repos/${slug(repo)}/commits/${full.head.sha}`;
    const [runs, statuses, reviews, compare, decision] = await Promise.all([
      // Every page: a monorepo's matrix builds run more than 100 checks on one commit.
      pages(`${commit}/check-runs`, (p: { check_runs?: GhCheckRun[] }) => p.check_runs ?? []),
      // The combined status: the latest of each context. A host without it has none.
      pages(`${commit}/status`, (p: { statuses?: GhStatus[] }) => p.statuses ?? []).catch(
        () => [] as GhStatus[],
      ),
      pages(`/repos/${slug(repo)}/pulls/${pull.number}/reviews`, (p: GhReview[]) => p),
      full.state === 'open'
        ? call<{ behind_by: number }>(
            `/repos/${slug(repo)}/compare/${encodeURIComponent(full.base.ref)}...${encodeURIComponent(full.head.ref)}`,
          ).catch(() => null)
        : Promise.resolve(null),
      // The decision only GraphQL gives. Without it (an older server, a token without the
      // scope) the reviews decide, as before.
      full.state === 'open'
        ? graphql<{ repository?: { pullRequest?: { reviewDecision?: string | null } | null } | null }>(
            'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewDecision } } }',
            { owner: repo.owner, name: repo.name, number: full.number },
            'read the review decision',
          )
            .then((d) => reviewDecisionOf(d.repository?.pullRequest?.reviewDecision))
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    return {
      number: full.number,
      url: full.html_url,
      title: full.title,
      state: full.merged_at ? 'merged' : full.state,
      draft: Boolean(full.draft),
      head: full.head.ref,
      base: full.base.ref,
      checks: checksOf(runs, statuses),
      review: decision ?? reviewOf(reviews),
      reviewers: reviewersOf(reviews),
      mergeable: full.mergeable ?? null,
      headSha: full.head.sha,
      body: full.body ?? '',
      ...(full.user ? { author: full.user.login } : {}),
      ...(typeof full.additions === 'number' ? { additions: full.additions } : {}),
      ...(typeof full.deletions === 'number' ? { deletions: full.deletions } : {}),
      ...(typeof full.changed_files === 'number' ? { changedFiles: full.changed_files } : {}),
      ...(compare ? { behindBy: compare.behind_by } : {}),
    };
  }

  return {
    id: GITHUB_ID,
    displayName: 'GitHub',
    capabilities: new Set([
      'prStatus',
      'reviewRequests',
      'createPr',
      'comments',
      'rerunChecks',
      'requestReview',
      'markReady',
      'postReview',
      'previews',
      'repos',
      'createRepo',
      'repoSettings',
    ]),
    async whoami() {
      return { name: (await call<{ login: string }>('/user')).login };
    },
    parseRemote(remoteUrl) {
      const parts = splitRemote(remoteUrl);
      if (!parts) return null;
      // `git@gh-work:acme/harbor`: an SSH host alias whose HostName is GitHub's.
      if (parts.host !== host && !(isSshRemote(remoteUrl) && resolveSshHost(parts.host) === host))
        return null;
      const [owner, name, extra] = parts.path.split('/');
      if (!owner || !name || extra) return null;
      return { host: GITHUB_ID, owner, name };
    },
    async repoInfo(repo) {
      const r = await call<{
        name: string;
        owner: { login: string };
        default_branch: string;
        private: boolean;
        html_url: string;
        clone_url?: string;
      }>(`/repos/${slug(repo)}`);
      return {
        host: GITHUB_ID,
        owner: r.owner.login,
        name: r.name,
        defaultBranch: r.default_branch,
        private: r.private,
        url: r.html_url,
        ...(r.clone_url ? { cloneUrl: r.clone_url } : {}),
      };
    },
    async prForBranch(repo, branch) {
      const pulls = await call<GhPull[]>(
        `/repos/${slug(repo)}/pulls?state=all&per_page=10&head=${encodeURIComponent(`${repo.owner}:${branch}`)}`,
      );
      const mine = pulls.filter((p) => p.head.ref === branch);
      const pick = mine.find((p) => p.state === 'open') ?? mine[0];
      return pick ? status(repo, pick) : null;
    },
    async prStatus(repo, number) {
      return status(repo, await call<GhPull>(`/repos/${slug(repo)}/pulls/${number}`));
    },
    async createDraftPr(repo, pr) {
      // Always a draft: marking it ready is yours.
      const made = await call<GhPull>(`/repos/${slug(repo)}/pulls`, 'POST', { ...pr, draft: true });
      return status(repo, made);
    },
    async updatePr(repo, number, patch) {
      const made = await call<GhPull>(`/repos/${slug(repo)}/pulls/${number}`, 'PATCH', patch);
      return status(repo, made);
    },
    async listPrComments(repo, number) {
      // Every page, not only the first 100: a busy PR's newest comments are the ones that matter.
      const all = async (path: string) => {
        const out: GhComment[] = [];
        for (let page = 1; page <= COMMENT_PAGES; page++) {
          const list = await call<GhComment[]>(`${path}?per_page=100&page=${page}`);
          out.push(...list);
          if (list.length < 100) break;
        }
        return out;
      };
      const [issue, lines] = await Promise.all([
        all(`/repos/${slug(repo)}/issues/${number}/comments`),
        all(`/repos/${slug(repo)}/pulls/${number}/comments`),
      ]);
      return [...issue, ...lines]
        .map((c): PrComment => ({
          id: String(c.id),
          author: c.user?.login ?? 'unknown',
          bot: c.user?.type === 'Bot' || /\[bot\]$/.test(c.user?.login ?? ''),
          body: c.body,
          ...(c.path ? { path: c.path } : {}),
          ...(typeof c.line === 'number' ? { line: c.line } : {}),
          ...(c.path ? { side: c.side === 'LEFT' ? ('old' as const) : ('new' as const) } : {}),
          ...(c.in_reply_to_id ? { replyTo: String(c.in_reply_to_id) } : {}),
          createdAt: new Date(c.created_at),
        }))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    },
    async rerunChecks(repo, checks) {
      for (const c of checks)
        if (c.id)
          await call(`/repos/${slug(repo)}/check-runs/${encodeURIComponent(c.id)}/rerequest`, 'POST', {});
    },
    async requestReview(repo, number, reviewers) {
      await call(`/repos/${slug(repo)}/pulls/${number}/requested_reviewers`, 'POST', { reviewers });
    },
    async markReady(repo, number) {
      const pull = await call<GhPull>(`/repos/${slug(repo)}/pulls/${number}`);
      if (!pull.node_id)
        throw new StruktError(
          'UNAVAILABLE',
          "GitHub didn't say which PR to mark ready. Nothing was changed.",
        );
      const done = await graphql<{
        markPullRequestReadyForReview?: { pullRequest?: { isDraft?: boolean } | null } | null;
      }>(
        'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }',
        { id: pull.node_id },
        'mark the PR ready for review',
      );
      if (done.markPullRequestReadyForReview?.pullRequest?.isDraft !== false)
        throw new StruktError(
          'UNAVAILABLE',
          'GitHub answered, but the PR is still a draft. Check it on GitHub, then try again.',
        );
    },
    async previewFor(repo, ref) {
      // Deployments of the commit first; without any, the branch's newest (an older commit's,
      // which verification reads as stale).
      const list = (q: string) => call<GhDeployment[]>(`/repos/${slug(repo)}/deployments?${q}&per_page=10`);
      let deployments = await list(`sha=${encodeURIComponent(ref.sha)}`);
      if (!deployments.length) deployments = await list(`ref=${encodeURIComponent(ref.branch)}`);
      if (!deployments.length) return null;
      const found = await Promise.all(
        deployments.slice(0, 5).map(async (deployment) => ({
          deployment,
          status: (
            await call<GhDeploymentStatus[]>(
              `/repos/${slug(repo)}/deployments/${deployment.id}/statuses?per_page=1`,
            )
          )[0],
        })),
      );
      return previewOf(found);
    },
    parsePrUrl(url) {
      const m = url
        .trim()
        .match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/[a-z]*)?\/?(?:[#?].*)?$/i);
      if (!m || m[1]!.toLowerCase() !== host) return null;
      return { repo: { host: GITHUB_ID, owner: m[2]!, name: m[3]! }, number: Number(m[4]) };
    },
    // GitHub keeps every PR's head here, forks included.
    prHeadRef: (number) => `refs/pull/${number}/head`,
    async postReview(repo, number, review) {
      // Only ever reached from your confirmed Post review; never by Strukt itself.
      const made = await call<{ id: number; html_url: string }>(
        `/repos/${slug(repo)}/pulls/${number}/reviews`,
        'POST',
        {
          commit_id: review.commitSha,
          event: EVENTS[review.event],
          ...(review.body ? { body: review.body } : {}),
          comments: review.comments.map((c) => ({
            path: c.path,
            line: c.line,
            side: c.side === 'old' ? 'LEFT' : 'RIGHT',
            body: c.body,
          })),
        },
      );
      return { id: String(made.id), url: made.html_url };
    },
    async listRepos() {
      // Most recently changed first; a few pages cover what people search for.
      const out: HostRepo[] = [];
      for (let page = 1; page <= REPO_PAGES; page++) {
        const list = await call<GhRepo[]>(
          `/user/repos?affiliation=owner,collaborator,organization_member&sort=updated&per_page=100&page=${page}`,
        );
        out.push(...list.map(hostRepoOf));
        if (list.length < 100) break;
      }
      return out;
    },
    async cloneUrl(repo) {
      const path = `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}.git`;
      return (await options.gitProtocol?.()) === 'ssh' ? `git@${host}:${path}` : `https://${host}/${path}`;
    },
    async gitAuth() {
      const token = await options.secrets.get(SECRET_NAMES.githubToken);
      return token ? { username: 'x-access-token', password: token } : null;
    },
    async repoOwners() {
      const [me, orgs] = await Promise.all([
        call<{ login: string }>('/user'),
        call<{ login: string }[]>('/user/orgs?per_page=100'),
      ]);
      return [
        { login: me.login, kind: 'user' as const },
        ...orgs.map((o) => ({ login: o.login, kind: 'org' as const })),
      ];
    },
    async createRepo(repo) {
      // A name already taken says so plainly, before GitHub's own 422.
      const taken = await call(`/repos/${slug({ host: GITHUB_ID, ...repo })}`).then(
        () => true,
        (e: unknown) => {
          if (e instanceof StruktError && e.code === 'NOT_FOUND') return false;
          throw e;
        },
      );
      if (taken) throw new StruktError('CONFLICT', `${repo.owner}/${repo.name} already exists on GitHub.`);
      const me = await call<{ login: string }>('/user');
      const body = {
        name: repo.name,
        private: repo.private,
        auto_init: false,
        ...(repo.description ? { description: repo.description } : {}),
      };
      const made = await call<GhRepo>(
        me.login.toLowerCase() === repo.owner.toLowerCase()
          ? '/user/repos'
          : `/orgs/${encodeURIComponent(repo.owner)}/repos`,
        'POST',
        body,
      );
      return repoInfoOf(made);
    },
    async applyRepoChange(repo, change) {
      await applyChange(call, `/repos/${slug(repo)}`, change);
    },
    async listReviewRequests() {
      const q = encodeURIComponent('is:pr is:open review-requested:@me archived:false');
      const found = await call<{
        items: {
          number: number;
          html_url: string;
          title: string;
          user: { login: string } | null;
          draft?: boolean;
          updated_at: string;
          repository_url: string;
        }[];
      }>(`/search/issues?q=${q}&per_page=50`);
      return found.items.map((i) => {
        const [owner = '', name = ''] = i.repository_url.split('/repos/')[1]?.split('/') ?? [];
        return {
          repo: { host: GITHUB_ID, owner, name },
          number: i.number,
          url: i.html_url,
          title: i.title,
          author: i.user?.login ?? 'unknown',
          draft: Boolean(i.draft),
          updatedAt: new Date(i.updated_at),
        };
      });
    },
  };
}
