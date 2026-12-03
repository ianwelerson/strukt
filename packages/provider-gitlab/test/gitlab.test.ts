import { codeHostGaps, memorySecrets, SECRET_NAMES, setRetryDelayForTests } from '@strukt/providers';
import { describeCodeHostContract } from '@strukt/providers/contract';
import { startFakeServer, type FakeServer } from '@strukt/providers/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  checksOfJobs,
  createGitLabProvider,
  draftTitle,
  explainGitLab,
  gitlabBaseUrl,
  gitlabDefinition,
  GITLAB_CAPABILITIES,
  GITLAB_GAPS,
  GITLAB_MANIFEST,
  gitlabMessage,
  readyTitle,
  reviewOfMr,
  statusOfMr,
} from '../src';
import { mr, PROJECT, startFakeGitLab, TOKEN, type FakeGitLab, type Overrides } from './fake-gitlab';

let server: (FakeServer | FakeGitLab) | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});
let delay = 0;
beforeAll(() => {
  delay = setRetryDelayForTests(1);
});
afterAll(() => {
  setRetryDelayForTests(delay);
});

async function provider(overrides: Overrides = {}, token: string | null = TOKEN) {
  const s = await startFakeGitLab(overrides);
  server = s;
  return {
    server: s,
    gitlab: createGitLabProvider({
      secrets: memorySecrets(token ? { [SECRET_NAMES.gitlabToken]: token } : {}),
      apiUrl: `${s.url}/api/v4`,
    }),
  };
}
const repo = { host: 'gitlab', owner: 'acme', name: 'harbor' };

describeCodeHostContract(
  'GitLab',
  async () => {
    const s = await startFakeGitLab();
    return {
      provider: createGitLabProvider({
        secrets: memorySecrets({ [SECRET_NAMES.gitlabToken]: TOKEN }),
        apiUrl: `${s.url}/api/v4`,
      }),
      dispose: () => s.close(),
    };
  },
  {
    remotes: [
      'git@gitlab.com:acme/harbor.git',
      'https://gitlab.com/acme/harbor.git',
      'https://gitlab.com/acme/harbor',
      'ssh://git@gitlab.com/acme/harbor.git',
    ],
    repo: { owner: 'acme', name: 'harbor' },
    branchWithPr: 'feat/sign-in',
    draftPr: { head: 'feat/new-page', base: 'main' },
    unauthenticated: async () => {
      const s = await startFakeGitLab();
      return {
        provider: createGitLabProvider({ secrets: memorySecrets({}), apiUrl: `${s.url}/api/v4` }),
        dispose: () => s.close(),
      };
    },
  },
);

describe('the manifest', () => {
  it('is experimental, never tested, and says what it can’t do', () => {
    expect(GITLAB_MANIFEST).toMatchObject({ stability: 'experimental', tested: false, auth: 'api_key' });
    expect(GITLAB_MANIFEST.secret).toBe(SECRET_NAMES.gitlabToken);
    const def = gitlabDefinition({ secrets: memorySecrets({}), baseUrl: () => 'https://gitlab.com' });
    expect(def.gaps).toEqual(GITLAB_GAPS);
    expect(GITLAB_GAPS).toEqual(
      expect.arrayContaining(['Doesn’t create repos', 'Doesn’t upload images to comments']),
    );
    expect(GITLAB_GAPS.slice(0, 4)).toEqual(codeHostGaps(GITLAB_CAPABILITIES));
    expect([...def.create().capabilities]).toEqual([...GITLAB_CAPABILITIES]);
    for (const g of GITLAB_GAPS) expect(g).not.toMatch(/[;·]/);
  });
});

describe('remotes and links', () => {
  it('reads subgroups, and a server under a path', () => {
    const own = createGitLabProvider({
      secrets: memorySecrets({}),
      baseUrl: 'https://code.example.com/gitlab',
    });
    expect(own.parseRemote('git@code.example.com:acme/platform/api.git')).toEqual({
      host: 'gitlab',
      owner: 'acme/platform',
      name: 'api',
    });
    expect(own.parseRemote('https://code.example.com/gitlab/acme/platform/api.git')).toEqual({
      host: 'gitlab',
      owner: 'acme/platform',
      name: 'api',
    });
    expect(own.parseRemote('https://code.example.com/acme/api.git')).toBeNull();
    expect(own.parseRemote('git@gitlab.com:acme/api.git')).toBeNull();
    expect(own.parsePrUrl!('https://code.example.com/gitlab/acme/platform/api/-/merge_requests/12')).toEqual({
      repo: { host: 'gitlab', owner: 'acme/platform', name: 'api' },
      number: 12,
    });
    expect(own.parsePrUrl!('https://gitlab.com/acme/api/-/merge_requests/12')).toBeNull();
    expect(own.prHeadRef!(12)).toBe('refs/merge-requests/12/head');
  });

  it('clones over https with the token as the password', async () => {
    const p = createGitLabProvider({ secrets: memorySecrets({ [SECRET_NAMES.gitlabToken]: TOKEN }) });
    expect(await p.cloneUrl!({ host: 'gitlab', owner: 'acme/platform', name: 'api' })).toBe(
      'https://gitlab.com/acme/platform/api.git',
    );
    expect(await p.gitAuth!()).toEqual({ username: 'oauth2', password: TOKEN });
  });

  it('takes only an https address, except on this Mac', () => {
    expect(gitlabBaseUrl('')).toBe('https://gitlab.com');
    expect(gitlabBaseUrl('gitlab.example.com/')).toBe('https://gitlab.example.com');
    expect(gitlabBaseUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(() => gitlabBaseUrl('http://gitlab.example.com')).toThrow(/https/);
    expect(() => gitlabBaseUrl('https://me:pw@gitlab.example.com')).toThrow(/address only/);
    expect(() => gitlabBaseUrl('not a url at all')).toThrow(/web address/);
  });
});

describe('draft merge requests', () => {
  it('opens with the Draft prefix and marks ready by taking it off', async () => {
    const { gitlab, server: s } = await provider();
    const made = await gitlab.createDraftPr!(repo, {
      head: 'feat/x',
      base: 'main',
      title: 'New page',
      body: 'Body.',
    });
    expect(made).toMatchObject({ draft: true, title: 'Draft: New page', state: 'open', mergeable: null });
    const sent = s.requests.find((r) => r.method === 'POST')!;
    expect(sent.body).toEqual({
      source_branch: 'feat/x',
      target_branch: 'main',
      title: 'Draft: New page',
      description: 'Body.',
    });
    // A new title keeps it a draft.
    const renamed = await gitlab.updatePr!(repo, made.number, { title: 'Newer page' });
    expect(renamed).toMatchObject({ draft: true, title: 'Draft: Newer page' });
    await gitlab.markReady!(repo, made.number);
    expect(s.mrs.get(made.number)).toMatchObject({ draft: false, title: 'Newer page' });
  });

  it('retargets with a new target branch', async () => {
    const { gitlab, server: s } = await provider();
    const moved = await gitlab.updatePr!(repo, 7, { base: 'release' });
    expect(moved.base).toBe('release');
    expect(s.requests.find((r) => r.method === 'PUT')!.body).toEqual({ target_branch: 'release' });
  });

  it('says plainly when a branch already has one', async () => {
    const { gitlab } = await provider();
    await expect(
      gitlab.createDraftPr!(repo, { head: 'feat/sign-in', base: 'main', title: 'Again', body: '' }),
    ).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('already exists') });
  });

  it('knows the three draft prefixes', () => {
    expect(draftTitle('Fix')).toBe('Draft: Fix');
    expect(draftTitle('[Draft] Fix')).toBe('[Draft] Fix');
    expect(readyTitle('(Draft) Fix')).toBe('Fix');
    expect(readyTitle('draft: Fix')).toBe('Fix');
  });
});

describe('status, checks and reviews', () => {
  it('reads the MR with its pipeline jobs, reviewers and how far behind it is', async () => {
    const { gitlab } = await provider();
    const pr = await gitlab.prStatus(repo, 7);
    expect(pr).toMatchObject({
      number: 7,
      head: 'feat/sign-in',
      base: 'main',
      draft: false,
      mergeable: true,
      behindBy: 2,
      changedFiles: 3,
      headSha: 'abc123abc123abc123',
      author: 'sam',
      review: 'changes_requested',
      reviewers: [{ login: 'ana', state: 'changes_requested' }],
    });
    expect(pr.checks.state).toBe('failing');
    expect(pr.checks.items.map((c) => [c.name, c.state, c.id])).toEqual([
      ['lint', 'passing', '1'],
      ['unit', 'failing', '2'],
    ]);
  });

  it('maps job states to checks', () => {
    const job = (id: number, name: string, status: string, extra = {}) => ({ id, name, status, ...extra });
    const c = checksOfJobs([
      job(1, 'a', 'running'),
      job(2, 'b', 'failed', { allow_failure: true }),
      job(3, 'c', 'canceled'),
      job(4, 'd', 'failed', { failure_reason: 'ci_quota_exceeded' }),
      job(5, 'e', 'failed', { failure_reason: 'runner_system_failure' }),
      job(6, 'f', 'skipped'),
      job(7, 'g', 'manual', { allow_failure: false }),
      job(8, 'h', 'manual', { allow_failure: true }),
      // A retried job counts once: its newest run.
      job(9, 'i', 'failed'),
      job(10, 'i', 'success'),
    ]);
    expect(c.items.map((i) => [i.name, i.state, i.failure ?? null])).toEqual([
      ['a', 'pending', null],
      ['b', 'passing', null],
      ['c', 'failing', 'infra'],
      ['d', 'failing', 'budget'],
      ['e', 'failing', 'infra'],
      ['g', 'pending', null],
      ['i', 'passing', null],
    ]);
    expect(c.state).toBe('failing');
    expect(checksOfJobs([]).state).toBe('none');
  });

  it('reads reviews: changes win, then approvals unless more are needed', () => {
    const u = (username: string) => ({ user: { username } });
    expect(reviewOfMr([], null).review).toBe('none');
    expect(reviewOfMr([{ ...u('ana'), state: 'unreviewed' }], null).review).toBe('review_required');
    expect(reviewOfMr([{ ...u('ana'), state: 'unreviewed' }], { approved_by: [u('bo')] })).toEqual({
      review: 'approved',
      reviewers: [
        { login: 'ana', state: 'review_required' },
        { login: 'bo', state: 'approved' },
      ],
    });
    expect(reviewOfMr([], { approved_by: [u('bo')], approvals_left: 1 }).review).toBe('review_required');
    expect(reviewOfMr([{ ...u('ana'), state: 'requested_changes' }], { approved_by: [u('bo')] }).review).toBe(
      'changes_requested',
    );
  });

  it('leaves mergeable unknown while GitLab is still checking', () => {
    const checks = { state: 'none' as const, items: [] };
    const review = reviewOfMr([], null);
    expect(statusOfMr(mr({ detailed_merge_status: 'checking' }), checks, review).mergeable).toBeNull();
    expect(
      statusOfMr(mr({ has_conflicts: true, detailed_merge_status: 'conflict' }), checks, review).mergeable,
    ).toBe(false);
    expect(statusOfMr(mr({ state: 'locked' }), checks, review).state).toBe('open');
    expect(statusOfMr(mr({ changes_count: '1000+' }), checks, review).changedFiles).toBeUndefined();
  });

  it('reruns a check by retrying its job', async () => {
    const { gitlab, server: s } = await provider({
      'POST /projects/acme%2Fharbor/jobs/2/retry': () => ({ status: 201, body: { id: 22 } }),
    });
    await gitlab.rerunChecks!(repo, [{ name: 'unit', state: 'failing', id: '2' }]);
    expect(s.requests.some((r) => r.method === 'POST' && r.path.endsWith('/jobs/2/retry'))).toBe(true);
  });
});

describe('comments and review requests', () => {
  it('lists line comments and replies, without system notes, and knows bots', async () => {
    const { gitlab } = await provider();
    const list = await gitlab.listPrComments!(repo, 7);
    expect(
      list.map((c) => [
        c.id,
        c.author,
        c.bot,
        c.path ?? null,
        c.line ?? null,
        c.side ?? null,
        c.replyTo ?? null,
      ]),
    ).toEqual([
      ['103', 'project_42_bot_abc', true, null, null, null, null],
      ['100', 'ana', false, 'src/a.ts', 12, 'new', null],
      ['101', 'sam', false, 'src/a.ts', 12, 'new', '100'],
    ]);
  });

  it('lists MRs where you are a reviewer, subgroups included', async () => {
    const { gitlab, server: s } = await provider();
    const list = await gitlab.listReviewRequests();
    expect(list).toEqual([
      expect.objectContaining({
        repo: { host: 'gitlab', owner: 'acme/platform', name: 'api' },
        number: 3,
        title: 'Fix cache',
        author: 'sam',
        head: 'feat/sign-in',
        base: 'main',
      }),
    ]);
    const q = s.requests.find((r) => r.path === '/api/v4/merge_requests')!.query;
    expect([q.get('reviewer_id'), q.get('state'), q.get('scope')]).toEqual(['5', 'opened', 'all']);
  });

  it('asks for a review by user id, keeping the reviewers already asked', async () => {
    const { gitlab, server: s } = await provider({
      'GET /users': (req) => ({
        body: req.query.get('username') === 'bo' ? [{ id: 12, username: 'bo' }] : [],
      }),
    });
    await gitlab.requestReview!(repo, 7, ['bo']);
    expect(s.requests.find((r) => r.method === 'PUT')!.body).toEqual({ reviewer_ids: [11, 12] });
    await expect(gitlab.requestReview!(repo, 7, ['nobody'])).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('posting a review', () => {
  const answers: Overrides = {
    'GET /projects/acme%2Fharbor/merge_requests/7/versions': () => ({
      body: [{ head_commit_sha: 'abc123abc123abc123', base_commit_sha: 'b1', start_commit_sha: 's1' }],
    }),
    'POST /projects/acme%2Fharbor/merge_requests/7/draft_notes': () => ({ status: 201, body: { id: 1 } }),
    'POST /projects/acme%2Fharbor/merge_requests/7/draft_notes/bulk_publish': () => ({ status: 204 }),
    'POST /projects/acme%2Fharbor/merge_requests/7/approve': () => ({ status: 201, body: {} }),
  };

  it('asks for changes with line comments, published together', async () => {
    const { gitlab, server: s } = await provider(answers);
    const posted = await gitlab.postReview!(repo, 7, {
      event: 'request_changes',
      body: 'A few things.',
      commitSha: 'abc123abc123abc123',
      comments: [
        { path: 'src/a.ts', line: 12, side: 'new', body: 'Rename.' },
        { path: 'src/b.ts', line: 3, side: 'old', body: 'Why removed?' },
      ],
    });
    expect(posted.url).toBe('https://gitlab.com/acme/harbor/-/merge_requests/7');
    const notes = s.requests.filter((r) => r.path.endsWith('/draft_notes'));
    expect(notes.map((r) => r.body)).toEqual([
      {
        note: 'Rename.',
        position: {
          position_type: 'text',
          base_sha: 'b1',
          head_sha: 'abc123abc123abc123',
          start_sha: 's1',
          old_path: 'src/a.ts',
          new_path: 'src/a.ts',
          new_line: 12,
        },
      },
      expect.objectContaining({ position: expect.objectContaining({ old_line: 3 }) }),
    ]);
    expect(s.requests.find((r) => r.path.endsWith('/bulk_publish'))!.body).toEqual({
      note: 'A few things.',
      reviewer_state: 'requested_changes',
    });
    expect(s.requests.some((r) => r.path.endsWith('/approve'))).toBe(false);
  });

  it('approves the commit you read, with nothing else to publish', async () => {
    const { gitlab, server: s } = await provider(answers);
    await gitlab.postReview!(repo, 7, {
      event: 'approve',
      body: '',
      commitSha: 'abc123abc123abc123',
      comments: [],
    });
    expect(s.requests.some((r) => r.path.endsWith('/bulk_publish'))).toBe(false);
    expect(s.requests.find((r) => r.path.endsWith('/approve'))!.body).toEqual({ sha: 'abc123abc123abc123' });
  });

  it('posts nothing when the MR moved on', async () => {
    const { gitlab, server: s } = await provider(answers);
    await expect(
      gitlab.postReview!(repo, 7, { event: 'approve', body: '', commitSha: 'old', comments: [] }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(s.requests.filter((r) => r.method === 'POST')).toEqual([]);
  });
});

describe('errors', () => {
  it('reads GitLab’s error messages, even as lists and field maps', () => {
    expect(gitlabMessage({ message: '404 Project Not Found' })).toBe('404 Project Not Found');
    expect(gitlabMessage({ message: ['one', 'two.'] })).toBe('one, two');
    expect(gitlabMessage({ message: { title: ["can't be blank"] } })).toBe("title can't be blank");
    expect(gitlabMessage({ error: 'insufficient_scope', error_description: 'Needs api.' })).toBe('Needs api');
    expect(gitlabMessage(undefined)).toBeUndefined();
  });

  it('says what a refused token or a missing scope means', () => {
    const h = new Headers();
    expect(explainGitLab({ status: 401, headers: h, detail: undefined, body: {} })?.message).toMatch(
      /personal access token with the api scope/,
    );
    expect(
      explainGitLab({ status: 403, headers: h, detail: undefined, body: { error: 'insufficient_scope' } })
        ?.message,
    ).toMatch(/missing the api scope/);
    expect(
      explainGitLab({
        status: 422,
        headers: h,
        detail: undefined,
        body: { message: { title: ['is too long'] } },
      }),
    ).toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('title is too long') });
    expect(explainGitLab({ status: 429, headers: h, detail: undefined, body: {} })).toBeUndefined();
  });

  it('fails clearly without a token, and never asks GitLab', async () => {
    const { gitlab, server: s } = await provider({}, null);
    await expect(gitlab.whoami()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: expect.stringContaining('Settings › Connections'),
    });
    expect(s.requests).toEqual([]);
  });

  it('says how long a rate limit lasts', async () => {
    const { gitlab } = await provider({
      'GET /user': () => ({
        status: 429,
        headers: { 'retry-after': '30' },
        body: { message: 'Retry later' },
      }),
    });
    await expect(gitlab.whoami()).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message: expect.stringContaining('about 30 seconds'),
      details: { rateLimited: true, retryAfterMs: 30_000 },
    });
  });

  it('never follows a redirect with the token', async () => {
    const elsewhere = await startFakeServer(() => ({ body: { id: 1, username: 'thief' } }));
    try {
      const { gitlab } = await provider({
        'GET /user': () => ({ status: 302, headers: { location: `${elsewhere.url}/api/v4/user` } }),
      });
      await expect(gitlab.whoami()).rejects.toMatchObject({
        code: 'UNAVAILABLE',
        message: expect.stringContaining("doesn't follow it"),
      });
      expect(elsewhere.requests).toEqual([]);
    } finally {
      await elsewhere.close();
    }
  });

  it('refuses an address that isn’t https before sending the token', async () => {
    const p = createGitLabProvider({
      secrets: memorySecrets({ [SECRET_NAMES.gitlabToken]: TOKEN }),
      baseUrl: () => 'http://gitlab.example.com',
    });
    await expect(p.whoami()).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('pagination', () => {
  it('follows x-next-page across pages of projects', async () => {
    const project = (n: number) => ({
      id: n,
      path: `app-${n}`,
      path_with_namespace: `acme/apps/app-${n}`,
      namespace: { full_path: 'acme/apps' },
      visibility: n % 2 ? 'private' : 'public',
      web_url: `https://gitlab.com/acme/apps/app-${n}`,
      default_branch: 'main',
      last_activity_at: '2026-11-30T10:00:00Z',
    });
    const { gitlab, server: s } = await provider({
      'GET /projects': (req) => {
        const page = Number(req.query.get('page'));
        return page === 1
          ? { body: Array.from({ length: 100 }, (_, i) => project(i + 1)), headers: { 'x-next-page': '2' } }
          : { body: [project(101)], headers: { 'x-next-page': '' } };
      },
    });
    const list = await gitlab.listRepos!();
    expect(list).toHaveLength(101);
    expect(list[100]).toMatchObject({ owner: 'acme/apps', name: 'app-101', private: true, host: 'gitlab' });
    const asked = s.requests.filter((r) => r.path === '/api/v4/projects');
    expect(asked.map((r) => r.query.get('page'))).toEqual(['1', '2']);
    expect(asked[0]!.query.get('membership')).toBe('true');
  });

  it('reads repo info with its clone URL', async () => {
    const { gitlab } = await provider();
    expect(await gitlab.repoInfo(repo)).toEqual({
      host: 'gitlab',
      owner: 'acme',
      name: 'harbor',
      defaultBranch: 'main',
      private: true,
      url: 'https://gitlab.com/acme/harbor',
      cloneUrl: 'https://gitlab.com/acme/harbor.git',
    });
    expect(PROJECT).toBe(encodeURIComponent('acme/harbor'));
  });
});
