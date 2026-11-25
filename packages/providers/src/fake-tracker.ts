import { StruktError, type PreviewSeen } from '@strukt/shared';
import type {
  CodeHostProvider,
  HostRepo,
  NewHostRepo,
  NewReview,
  PrComment,
  PrStatus,
  RepoChange,
  RepoRef,
  ReviewRequest,
} from './code-host';
import { splitRemote } from './code-host';
import {
  KEY_PATTERN,
  type ItemRef,
  type TrackerComment,
  type TrackerProvider,
  type TrackerStatus,
  type TrackerPriority,
  type TrackerUser,
  type TrackerCapability,
  type PriorityLevel,
  type WorkItem,
  type WorkItemDetail,
} from './tracker';

export interface FakeTrackerItem {
  key: string;
  title: string;
  /** A status id from `statuses`. */
  status: string;
  priority?: TrackerPriority;
  estimate?: number;
  parent?: string;
  blockedBy?: string[];
  labels?: string[];
  description?: string;
  comments?: { author: string; body: string; at?: Date }[];
  /** Not assigned to you: getItem finds it, listAssigned leaves it out. */
  unassigned?: boolean;
  /** Who it is assigned to, by user id (default: you, unless `unassigned`). */
  assignee?: string | null;
  updatedAt?: Date;
}

export interface FakeTrackerOptions {
  id?: string;
  displayName?: string;
  /** Where its links point ('https://fake.invalid'). */
  baseUrl?: string;
  statuses?: TrackerStatus[];
  items?: FakeTrackerItem[];
  /** The next listAssigned call fails with this message. */
  failNext?: string;
  /** setStatus answers but the status doesn't change (a tracker that refuses moves). */
  ignoreMoves?: boolean;
  /** Who whoami says you are. */
  account?: string;
  /** People items can be assigned to; the first is you. */
  users?: TrackerUser[];
  /** Leave out field changes (priority, title, assignee), like a tracker without them. */
  noFieldEdits?: boolean;
  /** Field changes answer that your key may not make them. */
  refuseFieldEdits?: boolean;
}

export const FAKE_USERS: TrackerUser[] = [
  { id: 'u-me', name: 'You', email: 'you@fake.invalid', me: true },
  { id: 'u-sam', name: 'Sam Rivera', email: 'sam@fake.invalid' },
  { id: 'u-ana', name: 'Ana Costa', email: 'ana@fake.invalid' },
];

const PRIORITY_NAME = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' } as const;

export const FAKE_STATUSES: TrackerStatus[] = [
  { id: 'st-backlog', name: 'Backlog', type: 'backlog' },
  { id: 'st-todo', name: 'Todo', type: 'todo' },
  { id: 'st-progress', name: 'In Progress', type: 'started' },
  { id: 'st-review', name: 'In Review', type: 'review' },
  { id: 'st-done', name: 'Done', type: 'done' },
  { id: 'st-canceled', name: 'Canceled', type: 'canceled' },
];

export interface FakeTracker extends TrackerProvider {
  /** The items as they are now (tests change them to simulate the tracker). */
  readonly items: FakeTrackerItem[];
  failNext(message: string): void;
  calls: string[];
}

/** A tracker kept in memory, for tests and for running the app without a real tracker. */
export function createFakeTracker(options: FakeTrackerOptions = {}): FakeTracker {
  const id = options.id ?? 'fake';
  const base = options.baseUrl ?? `https://${id}.invalid`;
  const statuses = options.statuses ?? FAKE_STATUSES;
  const items: FakeTrackerItem[] = (options.items ?? []).map((i) => ({ ...i }));
  let failure = options.failNext;
  const calls: string[] = [];
  let n = 0;
  const users = options.users ?? FAKE_USERS;
  const me = users.find((u) => u.me)?.id ?? users[0]?.id ?? 'u-me';
  const assigneeOf = (i: FakeTrackerItem) =>
    i.assignee !== undefined ? i.assignee : i.unassigned ? null : me;
  const capabilities = new Set<TrackerCapability>(['comment', 'setStatus', 'search', 'createItem']);
  if (!options.noFieldEdits)
    for (const c of ['setPriority', 'setTitle', 'setAssignee'] as const) capabilities.add(c);
  const refuse = () => {
    if (options.refuseFieldEdits)
      throw new StruktError(
        'UNAUTHORIZED',
        `${options.displayName ?? id} refused: you don't have permission to change this issue. Nothing was changed.`,
      );
  };

  const ref = (key: string): ItemRef => {
    const found = items.find((i) => i.key === key);
    return { provider: id, key, url: `${base}/issue/${key}`, ...(found ? { title: found.title } : {}) };
  };
  const statusOf = (statusId: string): TrackerStatus => {
    const s = statuses.find((x) => x.id === statusId);
    if (!s) throw new StruktError('INVALID_INPUT', `${id} has no status ${statusId}.`);
    return s;
  };
  const toItem = (i: FakeTrackerItem): WorkItem => ({
    ref: ref(i.key),
    title: i.title,
    status: statusOf(i.status),
    ...(i.priority ? { priority: { ...i.priority } } : {}),
    ...(i.estimate !== undefined ? { estimate: i.estimate } : {}),
    ...(i.parent ? { parent: ref(i.parent) } : {}),
    blockedBy: (i.blockedBy ?? []).map(ref),
    labels: i.labels ?? [],
    container: i.key.split('-')[0]!,
    updatedAt: i.updatedAt ?? new Date(0),
  });
  const find = (key: string) => {
    const item = items.find((i) => i.key === key);
    if (!item) throw new StruktError('NOT_FOUND', `${key} isn't in ${options.displayName ?? id}.`);
    return item;
  };

  return {
    id,
    displayName: options.displayName ?? 'Fake tracker',
    capabilities,
    items,
    calls,
    async containers() {
      const keys = [...new Set(items.map((i) => i.key.split('-')[0]!))];
      return (keys.length ? keys : ['FAKE']).map((key) => ({
        id: key,
        name: key,
        key,
        labels: [...new Set(items.flatMap((i) => i.labels ?? []))].sort(),
      }));
    },
    async createItem(item) {
      calls.push(`createItem ${item.title}`);
      const prefix = item.container ?? items[0]?.key.split('-')[0] ?? 'FAKE';
      const number = items.filter((i) => i.key.startsWith(`${prefix}-`)).length + 100 + ++n;
      const key = `${prefix}-${number}`;
      items.push({
        key,
        title: item.title,
        status: statuses[0]!.id,
        description: item.description,
        labels: item.labels,
        unassigned: true,
      });
      return ref(key);
    },
    failNext(message) {
      failure = message;
    },
    async whoami() {
      return { name: options.account ?? 'you@fake.invalid' };
    },
    async listAssigned() {
      calls.push('listAssigned');
      if (failure) {
        const message = failure;
        failure = undefined;
        throw new StruktError('UNAVAILABLE', message);
      }
      return items.filter((i) => !i.unassigned).map(toItem);
    },
    async getItem(key) {
      calls.push(`getItem ${key}`);
      const item = find(key);
      const comments: TrackerComment[] = (item.comments ?? []).map((c, i) => ({
        id: `${key}-c${i}`,
        author: c.author,
        body: c.body,
        createdAt: c.at ?? new Date(i * 1000),
      }));
      const detail: WorkItemDetail = {
        ...toItem(item),
        description: item.description ?? '',
        comments,
        children: items.filter((i) => i.parent === key).map((i) => ref(i.key)),
        assignee: users.find((u) => u.id === assigneeOf(item)) ?? null,
      };
      return detail;
    },
    ...(options.noFieldEdits
      ? {}
      : {
          async setPriority(key: string, priority: PriorityLevel | null) {
            calls.push(`setPriority ${key} ${priority ?? 'none'}`);
            refuse();
            const item = find(key);
            if (priority) item.priority = { level: priority, name: PRIORITY_NAME[priority] };
            else delete item.priority;
            item.updatedAt = new Date(Date.now() + ++n);
          },
          async setTitle(key: string, title: string) {
            calls.push(`setTitle ${key} ${title}`);
            refuse();
            find(key).title = title;
          },
          async assignees() {
            return users.map((u) => ({ ...u }));
          },
          async setAssignee(key: string, userId: string | null) {
            calls.push(`setAssignee ${key} ${userId ?? 'none'}`);
            refuse();
            const item = find(key);
            if (userId && !users.some((u) => u.id === userId))
              throw new StruktError('NOT_FOUND', `${options.displayName ?? id} has no user ${userId}.`);
            item.assignee = userId;
            item.unassigned = userId !== me;
          },
        }),
    async statuses() {
      return statuses.map((s) => ({ ...s }));
    },
    async setStatus(key, statusId) {
      calls.push(`setStatus ${key} ${statusId}`);
      const item = find(key);
      statusOf(statusId);
      if (!options.ignoreMoves) {
        item.status = statusId;
        item.updatedAt = new Date(Date.now() + ++n);
      }
    },
    async comment(key, markdown) {
      calls.push(`comment ${key}`);
      const item = find(key);
      item.comments = [...(item.comments ?? []), { author: 'you', body: markdown }];
    },
    async deleteComment(key, commentId) {
      calls.push(`deleteComment ${key} ${commentId}`);
      const item = find(key);
      const index = Number(commentId.slice(`${key}-c`.length));
      if (!commentId.startsWith(`${key}-c`) || !item.comments?.[index])
        throw new StruktError('NOT_FOUND', `${key} has no comment ${commentId}.`);
      item.comments = item.comments.filter((_, i) => i !== index);
    },
    parseKey(text) {
      const url = text.match(/\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)/);
      if (url) return url[1]!.toUpperCase();
      return text.match(KEY_PATTERN)?.[1] ?? null;
    },
  };
}

export interface FakeCodeHostOptions {
  id?: string;
  displayName?: string;
  host?: string;
  /** Who whoami says you are. */
  account?: string;
  prs?: (PrStatus & { repo: string; comments?: PrComment[] })[];
  reviewRequests?: ReviewRequest[];
  /** Report preview deployments (set them with `setPreview`). */
  previews?: boolean;
  /** What repoInfo gives as the clone URL (a local bare repo in tests). */
  cloneUrl?: string;
  /** Leave out image uploads, like a host without them. */
  noImages?: boolean;
  /**
   * Other remotes it owns, like local bare repos standing in for the host: the match's `owner`
   * and `name` groups name the repo.
   */
  remoteMatch?: RegExp;
  /** Repos you can reach, for Add a project; with it the host lists, creates and changes repos. */
  repos?: HostRepo[];
  /** Where a repo clones from (a local bare repo in tests). */
  cloneUrlOf?: (repo: RepoRef) => string;
  /** Makes the repo `createRepo` asks for (a local bare repo in tests) and returns its clone URL. */
  makeRepo?: (repo: NewHostRepo) => string;
  /** What `gitAuth` gives. */
  gitAuth?: { username: string; password: string } | null;
  /** The organizations you can create repos in, besides you. Default: acme. */
  orgs?: string[];
}

/** A PR the fake keeps, with its comments. */
export type FakePr = PrStatus & { repo: string; comments: PrComment[] };

/**
 * A code host kept in memory. Its remotes are `git@<host>:<owner>/<name>.git` and https. Every
 * write is logged in `calls`, so tests can check what Strukt did (and never did, like
 * marking a PR ready by itself).
 */
export function createFakeCodeHost(options: FakeCodeHostOptions = {}): CodeHostProvider & {
  prs: FakePr[];
  /** The PRs waiting for your review now; change it between syncs. */
  reviewRequests: ReviewRequest[];
  /** Reviews posted, in order. */
  reviews: { repo: string; number: number; review: NewReview }[];
  calls: { method: string; args: unknown[] }[];
  /** Fails the next calls of a method with this error (retries, outages). */
  failNext(method: string, error: Error, times?: number): void;
  /** What the host reports as a branch's newest preview (with `previews`). */
  setPreview(branch: string, seen: PreviewSeen | null): void;
  /** Images uploaded (PR evidence, review images). */
  uploads: { name: string; contentType: string; bytes: number; url: string }[];
} {
  const id = options.id ?? 'fakehost';
  const hostname = options.host ?? `${id}.invalid`;
  const prs: FakePr[] = (options.prs ?? []).map((p) => ({ ...p, comments: p.comments ?? [] }));
  const calls: { method: string; args: unknown[] }[] = [];
  const reviewRequests: ReviewRequest[] = [...(options.reviewRequests ?? [])];
  const reviews: { repo: string; number: number; review: NewReview }[] = [];
  const failures = new Map<string, { error: Error; times: number }>();
  const previews = new Map<string, PreviewSeen | null>();
  const uploads: { name: string; contentType: string; bytes: number; url: string }[] = [];
  const slug = (r: RepoRef) => `${r.owner}/${r.name}`;
  const log = (method: string, ...args: unknown[]) => {
    calls.push({ method, args });
    const f = failures.get(method);
    if (f && f.times > 0) {
      f.times--;
      throw f.error;
    }
  };
  const find = (repo: RepoRef, number: number) => {
    const pr = prs.find((p) => p.repo === slug(repo) && p.number === number);
    if (!pr) throw new StruktError('NOT_FOUND', `${slug(repo)} has no PR #${number}.`);
    return pr;
  };
  const view = (pr: FakePr): PrStatus => {
    const { comments: _comments, repo: _repo, ...rest } = pr;
    return structuredClone(rest);
  };
  const hostRepos = options.repos ? [...options.repos] : null;
  const repoMethods = hostRepos
    ? {
        async listRepos() {
          log('listRepos');
          return structuredClone(hostRepos);
        },
        cloneUrl: (repo: RepoRef) => options.cloneUrlOf?.(repo) ?? `https://${hostname}/${slug(repo)}.git`,
        async gitAuth() {
          return options.gitAuth ?? null;
        },
        async repoOwners() {
          return [
            { login: options.account ?? 'you', kind: 'user' as const },
            ...(options.orgs ?? ['acme']).map((login) => ({ login, kind: 'org' as const })),
          ];
        },
        async createRepo(repo: NewHostRepo) {
          log('createRepo', repo);
          if (hostRepos.some((r) => r.owner === repo.owner && r.name === repo.name))
            throw new StruktError('CONFLICT', `${repo.owner}/${repo.name} already exists.`);
          const cloneUrl = options.makeRepo?.(repo) ?? `https://${hostname}/${repo.owner}/${repo.name}.git`;
          hostRepos.push({
            host: id,
            owner: repo.owner,
            name: repo.name,
            description: repo.description ?? null,
            private: repo.private,
            fork: false,
            archived: false,
            url: `https://${hostname}/${repo.owner}/${repo.name}`,
            defaultBranch: 'main',
            updatedAt: null,
          });
          return {
            host: id,
            owner: repo.owner,
            name: repo.name,
            defaultBranch: 'main',
            private: repo.private,
            url: `https://${hostname}/${repo.owner}/${repo.name}`,
            cloneUrl,
          };
        },
        async applyRepoChange(repo: RepoRef, change: RepoChange) {
          log('applyRepoChange', slug(repo), change);
        },
      }
    : {};
  return {
    ...repoMethods,
    id,
    displayName: options.displayName ?? 'Fake code host',
    capabilities: new Set([
      ...(hostRepos ? (['repos', 'createRepo', 'repoSettings'] as const) : []),
      'prStatus',
      'reviewRequests',
      'createPr',
      'comments',
      'rerunChecks',
      'requestReview',
      'markReady',
      ...(options.previews ? (['previews'] as const) : []),
      'postReview',
      ...(options.noImages ? [] : (['uploadImage'] as const)),
    ]),
    prs,
    reviewRequests,
    reviews,
    calls,
    uploads,
    failNext(method, error, times = 1) {
      failures.set(method, { error, times });
    },
    setPreview(branch, seen) {
      previews.set(branch, seen);
    },
    ...(options.previews
      ? {
          async previewFor(_repo: RepoRef, ref: { branch: string }) {
            log('previewFor', ref.branch);
            return structuredClone(previews.get(ref.branch) ?? null);
          },
        }
      : {}),
    async whoami() {
      return { name: options.account ?? 'you' };
    },
    parseRemote(remoteUrl) {
      const local = options.remoteMatch?.exec(remoteUrl.trim());
      if (local?.groups?.owner && local.groups.name)
        return { host: id, owner: local.groups.owner, name: local.groups.name };
      const parts = splitRemote(remoteUrl);
      if (!parts || parts.host !== hostname) return null;
      const [owner, name] = parts.path.split('/');
      return owner && name ? { host: id, owner, name } : null;
    },
    async repoInfo(repo) {
      return {
        ...repo,
        defaultBranch: 'main',
        private: true,
        url: `https://${hostname}/${slug(repo)}`,
        ...(options.cloneUrl ? { cloneUrl: options.cloneUrl } : {}),
      };
    },
    async prForBranch(repo, branch) {
      const pr = prs.find((p) => p.repo === slug(repo) && p.head === branch);
      return pr ? view(pr) : null;
    },
    async prStatus(repo, number) {
      log('prStatus', number);
      return view(find(repo, number));
    },
    async listReviewRequests() {
      log('listReviewRequests');
      return structuredClone(reviewRequests);
    },
    parsePrUrl(url) {
      const m = url.trim().match(/^https:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?(?:[#?].*)?$/);
      if (!m || m[1]!.toLowerCase() !== hostname) return null;
      return { repo: { host: id, owner: m[2]!, name: m[3]! }, number: Number(m[4]) };
    },
    prHeadRef: (number) => `refs/pull/${number}/head`,
    async postReview(repo, number, review) {
      log('postReview', number, review);
      find(repo, number);
      reviews.push({ repo: slug(repo), number, review: structuredClone(review) });
      const n = reviews.length;
      return { id: String(n), url: `https://${hostname}/${slug(repo)}/pull/${number}#review-${n}` };
    },
    ...(options.noImages
      ? {}
      : {
          async uploadImage(_repo: RepoRef, image: { name: string; contentType: string; bytes: Uint8Array }) {
            log('uploadImage', image.name);
            const url = `https://${hostname}/images/${encodeURIComponent(image.name)}`;
            uploads.push({
              name: image.name,
              contentType: image.contentType,
              bytes: image.bytes.length,
              url,
            });
            return { url };
          },
        }),
    async createDraftPr(repo, pr) {
      log('createDraftPr', pr);
      const number = Math.max(0, ...prs.map((p) => p.number)) + 1;
      const made: FakePr = {
        repo: slug(repo),
        number,
        url: `https://${hostname}/${slug(repo)}/pull/${number}`,
        title: pr.title,
        body: pr.body,
        state: 'open',
        draft: true,
        head: pr.head,
        base: pr.base,
        checks: { state: 'pending', items: [] },
        review: 'none',
        mergeable: true,
        behindBy: 0,
        reviewers: [],
        comments: [],
      };
      prs.push(made);
      return view(made);
    },
    async updatePr(repo, number, patch) {
      log('updatePr', number, patch);
      const pr = find(repo, number);
      Object.assign(pr, patch);
      return view(pr);
    },
    async listPrComments(repo, number) {
      return structuredClone(find(repo, number).comments);
    },
    async rerunChecks(_repo, checks) {
      log(
        'rerunChecks',
        checks.map((c) => c.name),
      );
    },
    async requestReview(repo, number, reviewers) {
      log('requestReview', number, [...reviewers]);
      find(repo, number).review = 'review_required';
    },
    async markReady(repo, number) {
      log('markReady', number);
      find(repo, number).draft = false;
    },
  };
}
