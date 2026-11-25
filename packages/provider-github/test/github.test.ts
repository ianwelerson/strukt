import { memorySecrets, SECRET_NAMES } from '@strukt/providers';
import { describeCodeHostContract } from '@strukt/providers/contract';
import {
  scriptedAnswers,
  startFakeServer,
  type FakeResponse,
  type FakeServer,
} from '@strukt/providers/testing';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checksOf,
  ghGitProtocol,
  createGitHubProvider,
  previewOf,
  finishDeviceFlow,
  ghCliToken,
  reviewDecisionOf,
  reviewOf,
  startDeviceFlow,
  type RunCommand,
} from '../src';

const FIXTURES = JSON.parse(
  readFileSync(new URL('./fixtures/github.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const TOKEN = 'ghp_fixtureToken000000000000000000000';

/** A fake api.github.com that answers from the recorded fixtures and checks the token. */
async function fakeGitHub(prefix = ''): Promise<FakeServer> {
  // On a GitHub Enterprise server, its pages live on its own host.
  const onHost = (body: unknown) =>
    prefix
      ? (JSON.parse(
          JSON.stringify(body).replaceAll('https://github.com/', 'https://code.example.com/'),
        ) as unknown)
      : body;
  return startFakeServer((req) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`)
      return { status: 401, body: { message: 'Bad credentials' } };
    // A GitHub Enterprise server answers under its API root (`/api/v3`).
    if (prefix && !req.path.startsWith(prefix)) return { status: 404, body: { message: 'Not Found' } };
    const key = `${req.method} ${req.path.slice(prefix.length)}`;
    if (key === 'GET /repos/acme/harbor/pulls') {
      const head = req.query.get('head');
      const all = FIXTURES[key] as { head: { ref: string } }[];
      return { body: onHost(all.filter((p) => `acme:${p.head.ref}` === head)) };
    }
    if (key in FIXTURES) return { body: onHost(FIXTURES[key]) };
    return { status: 404, body: { message: 'Not Found' } };
  });
}

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function provider(token: string | null = TOKEN) {
  server = await fakeGitHub();
  return createGitHubProvider({
    secrets: memorySecrets(token ? { [SECRET_NAMES.githubToken]: token } : {}),
    apiUrl: server.url,
  });
}

describe('PR comments', () => {
  it('reads every page, not only the first 100', async () => {
    const comment = (id: number) => ({
      id,
      user: { login: 'sam', type: 'User' },
      body: `c${id}`,
      created_at: new Date(Date.UTC(2026, 10, 1, 0, 0, id)).toISOString(),
    });
    server = await startFakeServer((req) => {
      if (req.path === '/repos/acme/harbor/issues/5/comments') {
        const page = Number(req.query.get('page') ?? '1');
        const ids = page === 1 ? 100 : page === 2 ? 17 : 0;
        return { body: Array.from({ length: ids }, (_, i) => comment((page - 1) * 100 + i + 1)) };
      }
      if (req.path === '/repos/acme/harbor/pulls/5/comments') return { body: [] };
      return { status: 404, body: { message: 'Not Found' } };
    });
    const gh = createGitHubProvider({
      secrets: memorySecrets({ [SECRET_NAMES.githubToken]: TOKEN }),
      apiUrl: server.url,
    });
    const comments = await gh.listPrComments!({ host: 'github', owner: 'acme', name: 'harbor' }, 5);
    expect(comments).toHaveLength(117);
    expect(comments.at(-1)?.body).toBe('c117');
  });
});

describeCodeHostContract(
  'GitHub',
  async () => {
    const s = await fakeGitHub();
    return {
      provider: createGitHubProvider({
        secrets: memorySecrets({ [SECRET_NAMES.githubToken]: TOKEN }),
        apiUrl: s.url,
      }),
      dispose: () => s.close(),
    };
  },
  {
    remotes: [
      'git@github.com:acme/harbor.git',
      'https://github.com/acme/harbor.git',
      'https://github.com/acme/harbor',
      'ssh://git@github.com/acme/harbor.git',
    ],
    repo: { owner: 'acme', name: 'harbor' },
    branchWithPr: 'hbr-14-csv-export',
    draftPr: { head: 'hbr-14-csv-export', base: 'main' },
    unauthenticated: async () => {
      const s = await fakeGitHub();
      return {
        provider: createGitHubProvider({ secrets: memorySecrets({}), apiUrl: s.url }),
        dispose: () => s.close(),
      };
    },
  },
);

describe('GitHub provider', () => {
  const repo = { host: 'github', owner: 'acme', name: 'harbor' };

  it('prefers the open PR for a branch and reads checks, reviews and how far behind it is', async () => {
    const gh = await provider();
    expect(await gh.prForBranch(repo, 'hbr-14-csv-export')).toMatchObject({
      number: 9,
      url: 'https://github.com/acme/harbor/pull/9',
      title: 'HBR-14 CSV export, again',
      state: 'open',
      draft: true,
      head: 'hbr-14-csv-export',
      base: 'main',
      checks: {
        state: 'failing',
        items: [
          { name: 'test', state: 'passing', url: 'https://github.com/acme/harbor/runs/1' },
          { name: 'lint', state: 'failing', url: 'https://github.com/acme/harbor/runs/2' },
          { name: 'e2e', state: 'pending' },
        ],
      },
      review: 'approved',
      mergeable: true,
      behindBy: 3,
    });
  });

  it('opens drafts, updates them, reads comments, reruns checks and asks for review again', async () => {
    const gh = await provider();
    const made = await gh.createDraftPr!(repo, {
      head: 'hbr-14-csv-export',
      base: 'main',
      title: 'T',
      body: 'B',
    });
    expect(made.number).toBe(9);
    const sent = server!.requests.find((r) => r.method === 'POST' && r.path === '/repos/acme/harbor/pulls');
    expect(sent?.body).toEqual({
      head: 'hbr-14-csv-export',
      base: 'main',
      title: 'T',
      body: 'B',
      draft: true,
    });
    await gh.updatePr!(repo, 9, { base: 'release' });
    expect(server!.requests.find((r) => r.method === 'PATCH')?.body).toEqual({ base: 'release' });
    const comments = await gh.listPrComments!(repo, 9);
    expect(comments.map((c) => [c.author, c.bot, c.path ?? null])).toEqual([
      ['preview-bot[bot]', true, null],
      ['lena-m', false, null],
      ['lena-m', false, 'src/export.ts'],
      ['teammate', false, 'src/export.ts'],
    ]);
    expect(comments.at(-1)).toMatchObject({ side: 'new', replyTo: '201', line: 12 });
    await gh.rerunChecks!(repo, [
      { name: 'lint', state: 'failing', id: '2' },
      { name: 'x', state: 'failing' },
    ]);
    expect(server!.requests.some((r) => r.path === '/repos/acme/harbor/check-runs/2/rerequest')).toBe(true);
    await gh.requestReview!(repo, 9, ['lena-m']);
    expect(server!.requests.find((r) => r.path.endsWith('/requested_reviewers'))?.body).toEqual({
      reviewers: ['lena-m'],
    });
  });

  it('reads PR links, fetches heads from pull refs and posts reviews with line comments', async () => {
    const gh = await provider();
    expect(gh.parsePrUrl!('https://github.com/acme/harbor/pull/9')).toEqual({ repo, number: 9 });
    expect(gh.parsePrUrl!('https://github.com/acme/harbor/pull/9/files#diff')).toEqual({ repo, number: 9 });
    expect(gh.parsePrUrl!('https://example.invalid/acme/harbor/pull/9')).toBeNull();
    expect(gh.parsePrUrl!('https://github.com/acme/harbor/issues/9')).toBeNull();
    expect(gh.prHeadRef!(9)).toBe('refs/pull/9/head');
    expect(gh.capabilities.has('postReview')).toBe(true);
    // GitHub has no API for apps to upload images into comments.
    expect(gh.capabilities.has('uploadImage')).toBe(false);
    const posted = await gh.postReview!(repo, 9, {
      event: 'request_changes',
      body: 'Two things.',
      commitSha: 'bbb222',
      comments: [
        { path: 'src/export.ts', line: 12, side: 'new', body: 'Stream rows?' },
        { path: 'src/old.ts', line: 3, side: 'old', body: 'Why remove this?' },
      ],
    });
    expect(posted).toEqual({
      id: '8001',
      url: 'https://github.com/acme/harbor/pull/9#pullrequestreview-8001',
    });
    expect(server!.requests.find((r) => r.path.endsWith('/pulls/9/reviews'))?.body).toEqual({
      commit_id: 'bbb222',
      event: 'REQUEST_CHANGES',
      body: 'Two things.',
      comments: [
        { path: 'src/export.ts', line: 12, side: 'RIGHT', body: 'Stream rows?' },
        { path: 'src/old.ts', line: 3, side: 'LEFT', body: 'Why remove this?' },
      ],
    });
  });

  it('reads previews from deployments: the commit first, else the branch, never production', async () => {
    const SHA = 'c'.repeat(40);
    const OLD = 'a'.repeat(40);
    const deployments: Record<string, unknown[]> = {
      [`sha=${SHA}`]: [
        { id: 3, sha: SHA, ref: 'feat-x', production_environment: true, created_at: '2026-11-05T10:03:00Z' },
        { id: 2, sha: SHA, ref: 'feat-x', created_at: '2026-11-05T10:02:00Z' },
      ],
      'ref=feat-old': [{ id: 1, sha: OLD, ref: 'feat-old', created_at: '2026-11-04T09:00:00Z' }],
    };
    const statuses: Record<string, unknown[]> = {
      '3': [
        {
          state: 'success',
          environment_url: 'https://prod.example.invalid',
          created_at: '2026-11-05T10:04:00Z',
        },
      ],
      '2': [
        {
          state: 'success',
          environment_url: 'https://feat-x.preview.invalid',
          created_at: '2026-11-05T10:05:00Z',
        },
      ],
      '1': [
        {
          state: 'success',
          environment_url: 'https://feat-old.preview.invalid',
          created_at: '2026-11-04T09:01:00Z',
        },
      ],
    };
    server = await startFakeServer((req) => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, body: {} };
      if (req.path === '/repos/acme/harbor/deployments') {
        const q = req.query.get('sha') ? `sha=${req.query.get('sha')}` : `ref=${req.query.get('ref')}`;
        return { body: deployments[q] ?? [] };
      }
      const m = req.path.match(/^\/repos\/acme\/harbor\/deployments\/(\d+)\/statuses$/);
      if (m) return { body: statuses[m[1]!] ?? [] };
      return { status: 404, body: { message: 'Not Found' } };
    });
    const gh = createGitHubProvider({
      secrets: memorySecrets({ [SECRET_NAMES.githubToken]: TOKEN }),
      apiUrl: server.url,
    });
    expect(gh.capabilities.has('previews')).toBe(true);
    expect(await gh.previewFor!(repo, { branch: 'feat-x', sha: SHA })).toEqual({
      url: 'https://feat-x.preview.invalid',
      state: 'ready',
      sha: SHA,
      deployedAt: Date.parse('2026-11-05T10:05:00Z'),
    });
    // No deployment of this commit: the branch's newest, of an older commit.
    expect(await gh.previewFor!(repo, { branch: 'feat-old', sha: 'b'.repeat(40) })).toMatchObject({
      url: 'https://feat-old.preview.invalid',
      state: 'ready',
      sha: OLD,
    });
    expect(await gh.previewFor!(repo, { branch: 'none', sha: 'b'.repeat(40) })).toBeNull();
  });

  it('works out a preview from deployment states', () => {
    const d = (id: number, extra: object = {}) => ({
      id,
      sha: `${id}`.repeat(40),
      ref: 'b',
      created_at: '2026-11-05T10:00:00Z',
      ...extra,
    });
    const st = (state: string, url?: string) =>
      ({ state, environment_url: url ?? null, created_at: '2026-11-05T10:00:00Z' }) as never;
    expect(previewOf([{ deployment: d(1), status: st('in_progress') }])).toMatchObject({ state: 'building' });
    expect(previewOf([{ deployment: d(1), status: undefined }])).toMatchObject({ state: 'building' });
    expect(previewOf([{ deployment: d(1), status: st('failure') }])).toMatchObject({ state: 'failed' });
    // A replaced deploy doesn't count; a ready one beats a newer one still building.
    expect(previewOf([{ deployment: d(1), status: st('inactive', 'https://old.invalid') }])).toBeNull();
    expect(
      previewOf([
        { deployment: d(2), status: st('queued') },
        { deployment: d(1), status: st('success', 'https://p.invalid') },
      ]),
    ).toMatchObject({ state: 'ready', url: 'https://p.invalid' });
    // Success without a URL isn't a preview to open.
    expect(previewOf([{ deployment: d(1), status: st('success') }])).toBeNull();
  });

  it('tells infrastructure and budget failures from real ones', () => {
    const { items } = checksOf([
      { name: 'a', status: 'completed', conclusion: 'startup_failure' },
      {
        name: 'b',
        status: 'completed',
        conclusion: 'failure',
        output: { title: 'The job was not started because your spending limit needs to be increased.' },
      },
      { name: 'c', status: 'completed', conclusion: 'failure' },
    ]);
    expect(items.map((i) => i.failure ?? 'real')).toEqual(['infra', 'budget', 'real']);
  });

  it('reports a merged PR as merged', async () => {
    const gh = await provider();
    expect(await gh.prStatus(repo, 12)).toMatchObject({ state: 'merged', checks: { state: 'passing' } });
  });

  it('lists review requests with their repo', async () => {
    const gh = await provider();
    const [r] = await gh.listReviewRequests();
    expect(r).toEqual({
      repo,
      number: 31,
      url: 'https://github.com/acme/harbor/pull/31',
      title: 'Board drag and drop',
      author: 'teammate',
      draft: false,
      updatedAt: new Date('2026-11-04T08:30:00Z'),
    });
    expect(server!.requests.at(-1)!.query.get('q')).toBe('is:pr is:open review-requested:@me archived:false');
  });

  it('says how to connect when there is no token, and never puts the token in an error', async () => {
    await expect((await provider(null)).whoami()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: expect.stringContaining('gh auth login'),
    });
    await server!.close();
    const wrong = await provider('ghp_wrongToken0000000000000000000000');
    const error = (await wrong.whoami().catch((e: unknown) => e)) as Error;
    expect(error).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(JSON.stringify({ m: error.message, s: error.stack })).not.toContain('ghp_');
  });

  it("makes remotes in the GitHub CLI's git protocol: ssh when you chose it", async () => {
    const ref = { host: 'github', owner: 'acme', name: 'harbor' };
    const of = (gitProtocol?: () => Promise<'ssh' | 'https'>) =>
      createGitHubProvider({ secrets: memorySecrets({}), ...(gitProtocol ? { gitProtocol } : {}) }).cloneUrl!(
        ref,
      );
    expect(await of()).toBe('https://github.com/acme/harbor.git');
    expect(await of(async () => 'ssh')).toBe('git@github.com:acme/harbor.git');
    const asked: string[][] = [];
    const read = ghGitProtocol({
      host: 'git.acme.dev',
      run: async (_f, args) => {
        asked.push([...args]);
        return 'ssh\n';
      },
    });
    expect(await read()).toBe('ssh');
    expect(asked[0]).toEqual(['config', 'get', 'git_protocol', '--host', 'git.acme.dev']);
    expect(await ghGitProtocol({ run: async () => Promise.reject(new Error('no gh')) })()).toBe('https');
  });

  it('only claims github.com remotes', async () => {
    const gh = await provider();
    expect(gh.parseRemote('git@gitlab.com:acme/harbor.git')).toBeNull();
    expect(gh.parseRemote('https://github.com/acme')).toBeNull();
    expect(gh.parseRemote('https://github.com/acme/harbor/tree/main')).toBeNull();
  });

  it('claims the remotes of the GitHub Enterprise server its API root names', () => {
    const ghe = createGitHubProvider({ secrets: memorySecrets({}), apiUrl: 'https://git.acme.dev/api/v3' });
    expect(ghe.parseRemote('git@git.acme.dev:acme/harbor.git')).toMatchObject({
      owner: 'acme',
      name: 'harbor',
    });
    expect(ghe.parseRemote('git@github.com:acme/harbor.git')).toBeNull();
  });

  it('reads commit statuses as checks too, once per name', () => {
    const checks = checksOf(
      [{ name: 'build', status: 'completed', conclusion: 'success' }],
      [
        { context: 'build', state: 'success' },
        { context: 'words', state: 'failure', target_url: 'https://ci.invalid/words' },
        { context: 'deploy', state: 'pending' },
      ],
    );
    expect(checks.items).toEqual([
      { name: 'build', state: 'passing' },
      { name: 'words', state: 'failing', url: 'https://ci.invalid/words' },
      { name: 'deploy', state: 'pending' },
    ]);
    expect(checks.state).toBe('failing');
    expect(checksOf([], [{ context: 'ok', state: 'success' }]).state).toBe('passing');
  });

  it('works out check and review states', () => {
    expect(checksOf([])).toEqual({ state: 'none', items: [] });
    expect(checksOf([{ name: 'a', status: 'queued', conclusion: null }]).state).toBe('pending');
    expect(checksOf([{ name: 'a', status: 'completed', conclusion: 'skipped' }]).state).toBe('passing');
    expect(reviewOf([])).toBe('none');
    expect(reviewOf([{ user: { login: 'a' }, state: 'COMMENTED' }])).toBe('review_required');
    expect(
      reviewOf([
        { user: { login: 'a' }, state: 'APPROVED' },
        { user: { login: 'b' }, state: 'CHANGES_REQUESTED' },
      ]),
    ).toBe('changes_requested');
  });
});

describe('GitHub sign-in', () => {
  it('reuses the GitHub CLI login without keeping it', async () => {
    const calls: string[][] = [];
    const run: RunCommand = async (file, args) => {
      calls.push([file, ...args]);
      return `${TOKEN}\n`;
    };
    const source = ghCliToken({ run });
    expect(await source.get(SECRET_NAMES.githubToken)).toBe(TOKEN);
    expect(await source.get('linear.apiKey')).toBeUndefined();
    expect(calls).toEqual([['gh', 'auth', 'token', '--hostname', 'github.com']]);
    expect(
      await ghCliToken({ run: async () => 'no oauth token found' }).get(SECRET_NAMES.githubToken),
    ).toBeUndefined();
    expect(
      await ghCliToken({
        run: async () => {
          throw new Error('gh: not found');
        },
      }).get(SECRET_NAMES.githubToken),
    ).toBeUndefined();
  });

  it('runs the device flow: a code to enter, then a token after pending and slow down', async () => {
    let polls = 0;
    server = await startFakeServer((req) => {
      if (req.path === '/login/device/code')
        return {
          body: {
            device_code: 'dev-1',
            user_code: 'ABCD-1234',
            verification_uri: 'https://github.com/login/device',
            expires_in: 900,
            interval: 5,
          },
        };
      polls++;
      if (polls === 1) return { body: { error: 'authorization_pending' } };
      if (polls === 2) return { body: { error: 'slow_down', interval: 10 } };
      return { body: { access_token: 'gho_deviceToken', token_type: 'bearer' } };
    });
    const opts = { clientId: 'Iv1.test', baseUrl: server.url };
    const code = await startDeviceFlow(opts);
    expect(code).toMatchObject({ userCode: 'ABCD-1234', intervalS: 5 });
    const waits: number[] = [];
    let t = 0;
    const token = await finishDeviceFlow({
      ...opts,
      code,
      sleep: async (ms) => {
        waits.push(ms);
        t += ms;
      },
      now: () => t,
    });
    expect(token).toBe('gho_deviceToken');
    expect(waits).toEqual([5000, 5000, 10000]);
    expect(server.requests[1]!.body).toMatchObject({
      device_code: 'dev-1',
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
  });

  it('stops when you decline', async () => {
    server = await startFakeServer(() => ({ body: { error: 'access_denied' } }));
    await expect(
      finishDeviceFlow({
        clientId: 'x',
        baseUrl: server.url,
        code: { deviceCode: 'd', userCode: 'u', verificationUri: 'v', expiresInS: 60, intervalS: 1 },
        sleep: async () => {},
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('errors, expiry and reconnecting', () => {
  const repo = { host: 'github', owner: 'acme', name: 'harbor' };
  /** A host that answers every request with one status, headers and body until told otherwise. */
  async function failing(status: number, headers: Record<string, string> = {}, message?: string) {
    let answer: { status: number; headers: Record<string, string>; message?: string } = {
      status,
      headers,
      ...(message ? { message } : {}),
    };
    server = await startFakeServer(() =>
      answer.status === 200
        ? { body: { login: 'octo' } }
        : { status: answer.status, headers: answer.headers, body: { message: answer.message ?? 'nope' } },
    );
    return {
      url: server.url,
      set: (next: typeof answer) => {
        answer = next;
      },
    };
  }
  const gh = (url: string, token: string | null = TOKEN) =>
    createGitHubProvider({
      secrets: memorySecrets(token ? { [SECRET_NAMES.githubToken]: token } : {}),
      apiUrl: url,
    });
  const said = (p: Promise<unknown>) =>
    p.then(
      () => 'no error',
      (e: unknown) => `${(e as { code?: string }).code}: ${(e as Error).message}`,
    );

  it('says what happened and the fix for each failure GitHub can answer', async () => {
    const h = await failing(401, {}, 'Bad credentials');
    expect(await said(gh(h.url).whoami())).toBe(
      "UNAUTHORIZED: GitHub didn't accept the sign-in. Connect it again.",
    );
    h.set({ status: 403, headers: { 'x-github-sso': 'required; url=https://github.com/orgs/acme/sso?x=1' } });
    expect(await said(gh(h.url).repoInfo(repo))).toMatch(
      /^UNAUTHORIZED: The organization uses single sign-on.*Approve it at https:\/\/github.com\/orgs\/acme\/sso\?x=1/,
    );
    h.set({ status: 403, headers: { 'x-accepted-oauth-scopes': 'repo', 'x-oauth-scopes': 'read:org' } });
    expect(await said(gh(h.url).repoInfo(repo))).toMatch(
      /^UNAUTHORIZED: Your GitHub token is missing the repo scope/,
    );
    h.set({ status: 403, headers: {}, message: 'Resource not accessible by integration' });
    expect(
      await said(gh(h.url).createDraftPr!(repo, { head: 'a', base: 'main', title: 't', body: 'b' })),
    ).toMatch(/^UNAUTHORIZED: GitHub refused: your sign-in can read this repo but not change it/);
    h.set({ status: 403, headers: { 'x-ratelimit-remaining': '0' } });
    expect(await said(gh(h.url).whoami())).toMatch(/^UNAVAILABLE: GitHub's rate limit is used up/);
    h.set({ status: 404, headers: {} });
    expect(await said(gh(h.url).repoInfo(repo))).toMatch(
      /^NOT_FOUND: GitHub has nothing there that your sign-in can see/,
    );
    h.set({ status: 422, headers: {}, message: 'A pull request already exists for acme:a.' });
    expect(
      await said(gh(h.url).createDraftPr!(repo, { head: 'a', base: 'main', title: 't', body: 'b' })),
    ).toBe(
      'INVALID_INPUT: GitHub refused the change: A pull request already exists for acme:a.. Nothing was changed.',
    );
    h.set({ status: 502, headers: {} });
    expect(await said(gh(h.url).whoami())).toBe(
      'UNAVAILABLE: GitHub is having trouble (it answered 502). Try again in a few minutes.',
    );
  });

  it('says when nothing is connected, and when the network is down', async () => {
    expect(await said(gh('http://127.0.0.1:9', null).whoami())).toMatch(
      /^UNAUTHORIZED: GitHub isn’t connected. Sign in with the GitHub CLI \(gh auth login\)/,
    );
    expect(await said(gh('http://127.0.0.1:9').whoami())).toBe(
      "UNAVAILABLE: Can't reach GitHub. Check your connection.",
    );
  });

  it('works again after you reconnect, with no restart', async () => {
    let good = 'ghp_revoked000000000000000000000000000';
    server = await startFakeServer((req) =>
      req.headers.authorization === `Bearer ${good}` && good.startsWith('ghp_new')
        ? { body: { login: 'octo' } }
        : { status: 401, body: { message: 'Bad credentials' } },
    );
    // One provider, as the engine keeps it. The Keychain changes under it.
    const kept = new Map<string, string>([[SECRET_NAMES.githubToken, good]]);
    const provider = createGitHubProvider({
      secrets: { get: async (n) => kept.get(n) },
      apiUrl: server.url,
    });
    expect(await said(provider.whoami())).toMatch(/^UNAUTHORIZED/);
    // A signed-out GitHub CLI gives no token at all.
    kept.delete(SECRET_NAMES.githubToken);
    expect(await said(provider.whoami())).toMatch(/isn’t connected/);
    good = 'ghp_new00000000000000000000000000000000';
    kept.set(SECRET_NAMES.githubToken, good);
    expect(await provider.whoami()).toEqual({ name: 'octo' });
  });

  it('reads a signed-out GitHub CLI as no token', async () => {
    const out = ghCliToken({
      run: async () => {
        throw new Error('You are not logged into any GitHub hosts. To log in, run: gh auth login');
      },
    });
    expect(await out.get(SECRET_NAMES.githubToken)).toBeUndefined();
  });
});

// GitHub Enterprise: the same suite against a server whose API root is `/api/v3` on its own host.
describeCodeHostContract(
  'GitHub Enterprise (a fake server)',
  async () => {
    const s = await fakeGitHub('/api/v3');
    return {
      provider: createGitHubProvider({
        secrets: memorySecrets({ [SECRET_NAMES.githubToken]: TOKEN }),
        apiUrl: `${s.url}/api/v3`,
        host: 'code.example.com',
      }),
      dispose: () => s.close(),
    };
  },
  {
    remotes: ['git@code.example.com:acme/harbor.git', 'https://code.example.com/acme/harbor.git'],
    repo: { owner: 'acme', name: 'harbor' },
    branchWithPr: 'hbr-14-csv-export',
    draftPr: { head: 'hbr-14-csv-export', base: 'main' },
    unauthenticated: async () => {
      const s = await fakeGitHub('/api/v3');
      return {
        provider: createGitHubProvider({
          secrets: memorySecrets({}),
          apiUrl: `${s.url}/api/v3`,
          host: 'code.example.com',
        }),
        dispose: () => s.close(),
      };
    },
  },
);

describe("a PR's review decision (GraphQL)", () => {
  const repo = { host: 'github', owner: 'acme', name: 'harbor' };
  /** The recorded REST answers, and a GraphQL endpoint that answers `answer` (or fails). */
  async function host(answer: unknown) {
    server = await startFakeServer((req) => {
      if (req.method === 'POST' && req.path === '/graphql')
        return answer === undefined ? { status: 502, body: { message: 'Bad gateway' } } : { body: answer };
      const key = `${req.method} ${req.path}`;
      if (key in FIXTURES) return { body: FIXTURES[key] };
      return { status: 404, body: { message: 'Not Found' } };
    });
    return createGitHubProvider({
      secrets: memorySecrets({ [SECRET_NAMES.githubToken]: TOKEN }),
      apiUrl: server.url,
    });
  }
  const decided = (d: string | null) => ({ data: { repository: { pullRequest: { reviewDecision: d } } } });

  it("takes GitHub's decision over the reviews: one approval may not be enough", async () => {
    // The recorded reviews approve PR 9; the branch's rules still want another.
    let gh = await host(decided('REVIEW_REQUIRED'));
    expect(await gh.prStatus(repo, 9)).toMatchObject({
      draft: true,
      state: 'open',
      review: 'review_required',
    });
    const sent = server!.requests.find((r) => r.path === '/graphql');
    expect(sent?.body).toMatchObject({ variables: { owner: 'acme', name: 'harbor', number: 9 } });
    await server!.close();
    gh = await host(decided('CHANGES_REQUESTED'));
    expect((await gh.prStatus(repo, 9)).review).toBe('changes_requested');
    await server!.close();
    gh = await host(decided('APPROVED'));
    expect((await gh.prStatus(repo, 9)).review).toBe('approved');
  });

  it('falls back to the reviews without review rules, or when GraphQL fails', async () => {
    let gh = await host(decided(null));
    expect((await gh.prStatus(repo, 9)).review).toBe('approved');
    await server!.close();
    gh = await host(undefined);
    expect((await gh.prStatus(repo, 9)).review).toBe('approved');
  });

  it('maps each decision', () => {
    expect(reviewDecisionOf('APPROVED')).toBe('approved');
    expect(reviewDecisionOf('CHANGES_REQUESTED')).toBe('changes_requested');
    expect(reviewDecisionOf('REVIEW_REQUIRED')).toBe('review_required');
    expect(reviewDecisionOf(null)).toBeNull();
    expect(reviewDecisionOf(undefined)).toBeNull();
  });
});

describe('marking a PR ready (GraphQL)', () => {
  const repo = { host: 'github', owner: 'acme', name: 'harbor' };
  /** A host whose GraphQL endpoint answers with `answer`, always on HTTP 200 like GitHub does. */
  async function host(answer: unknown, prefix = '') {
    server = await startFakeServer((req) => {
      if (req.path === `${prefix}/repos/acme/harbor/pulls/9`)
        return {
          body: { number: 9, node_id: 'PR_kw9', head: { ref: 'a', sha: 's' }, base: { ref: 'main' } },
        };
      if (req.method === 'POST' && req.path === (prefix ? '/api/graphql' : '/graphql'))
        return { body: answer };
      return { status: 404, body: { message: 'Not Found' } };
    });
    return createGitHubProvider({
      secrets: memorySecrets({ [SECRET_NAMES.githubToken]: TOKEN }),
      apiUrl: `${server.url}${prefix}`,
    });
  }
  const said = (p: Promise<unknown>) =>
    p.then(
      () => 'no error',
      (e: unknown) => `${(e as { code?: string }).code}: ${(e as Error).message}`,
    );
  const ready = { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } };

  it('marks it ready and sends the PR node id', async () => {
    const gh = await host(ready);
    await gh.markReady!(repo, 9);
    const sent = server!.requests.find((r) => r.path === '/graphql');
    expect(sent?.body).toMatchObject({ variables: { id: 'PR_kw9' } });
    expect(sent?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('reads errors GitHub sends on HTTP 200 as a failure, not success', async () => {
    let gh = await host({
      data: { markPullRequestReadyForReview: null },
      errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }],
    });
    expect(await said(gh.markReady!(repo, 9))).toBe(
      "UNAUTHORIZED: GitHub refused to mark the PR ready for review: your sign-in can't change this PR. Nothing was changed. GitHub said: Resource not accessible by integration.",
    );
    await server!.close();
    gh = await host({ data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] });
    expect(await said(gh.markReady!(repo, 9))).toMatch(/^UNAVAILABLE: GitHub's rate limit is used up/);
    await server!.close();
    gh = await host({ data: null, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a node' }] });
    expect(await said(gh.markReady!(repo, 9))).toMatch(/^NOT_FOUND: GitHub couldn't find the PR/);
    await server!.close();
    gh = await host({ errors: [{ message: 'Something went wrong' }] });
    expect(await said(gh.markReady!(repo, 9))).toBe(
      "UNAVAILABLE: GitHub didn't mark the PR ready for review. Nothing was changed. GitHub said: Something went wrong.",
    );
  });

  it('fails when the answer is empty or the PR is still a draft', async () => {
    let gh = await host({});
    expect(await said(gh.markReady!(repo, 9))).toMatch(/^UNAVAILABLE: GitHub sent an empty answer/);
    await server!.close();
    gh = await host({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: true } } } });
    expect(await said(gh.markReady!(repo, 9))).toMatch(/still a draft/);
  });

  it('never puts the token in a GraphQL error', async () => {
    const gh = await host({ errors: [{ type: 'FORBIDDEN', message: 'no' }] });
    const error = (await gh.markReady!(repo, 9).catch((e: unknown) => e)) as Error;
    expect(`${error.message} ${JSON.stringify((error as { details?: unknown }).details)}`).not.toContain(
      TOKEN,
    );
  });

  it('asks a GitHub Enterprise server at /api/graphql, beside its REST root', async () => {
    const gh = await host(ready, '/api/v3');
    await gh.markReady!(repo, 9);
    expect(server!.requests.some((r) => r.path === '/api/graphql')).toBe(true);
  });
});

describe('limits, pages and retries', () => {
  const repo = { host: 'github', owner: 'acme', name: 'harbor' };
  const gh = () =>
    createGitHubProvider({
      secrets: memorySecrets({ [SECRET_NAMES.githubToken]: TOKEN }),
      apiUrl: server!.url,
    });
  const said = (p: Promise<unknown>) =>
    p.then(
      () => 'no error',
      (e: unknown) => `${(e as { code?: string }).code}: ${(e as Error).message}`,
    );

  it('reads every page of check runs, statuses and reviews, not only the first 100', async () => {
    const run = (i: number) => ({ id: i, name: `job ${i}`, status: 'completed', conclusion: 'success' });
    const pull = {
      number: 9,
      html_url: 'https://github.com/acme/harbor/pull/9',
      title: 'T',
      state: 'closed',
      merged_at: null,
      head: { ref: 'a', sha: 'sha9' },
      base: { ref: 'main' },
    };
    server = await startFakeServer((req) => {
      const page = Number(req.query.get('page') ?? '1');
      if (req.path === '/repos/acme/harbor/pulls/9') return { body: pull };
      if (req.path === '/repos/acme/harbor/commits/sha9/check-runs') {
        const n = page === 1 ? 100 : page === 2 ? 20 : 0;
        return {
          body: {
            total_count: 120,
            check_runs: Array.from({ length: n }, (_, i) => run((page - 1) * 100 + i + 1)),
          },
        };
      }
      if (req.path === '/repos/acme/harbor/commits/sha9/status')
        return {
          body: {
            statuses: Array.from({ length: page === 1 ? 100 : 1 }, (_, i) => ({
              context: `ci/${page}-${i}`,
              state: page === 2 ? 'failure' : 'success',
            })),
          },
        };
      if (req.path === '/repos/acme/harbor/pulls/9/reviews')
        return {
          body:
            page === 1
              ? Array.from({ length: 100 }, () => ({ user: { login: 'lena' }, state: 'COMMENTED' }))
              : [{ user: { login: 'lena' }, state: 'CHANGES_REQUESTED' }],
        };
      return { status: 404, body: { message: 'Not Found' } };
    });
    const status = await gh().prStatus(repo, 9);
    expect(status.checks.items).toHaveLength(221);
    // The failing status sits on the second page.
    expect(status.checks.state).toBe('failing');
    // The verdict that counts is on the second page of reviews.
    expect(status.review).toBe('changes_requested');
    expect(
      server.requests.filter((r) => r.path.endsWith('/check-runs')).map((r) => r.query.get('per_page')),
    ).toEqual(['100', '100']);
  });

  it('reads a secondary rate limit as a wait, not a refusal that asks you to reconnect', async () => {
    server = await startFakeServer(() => ({
      status: 403,
      headers: {
        'retry-after': '60',
        'x-ratelimit-remaining': '37',
        // GitHub sends these on every answer; they must not read as a missing scope.
        'x-accepted-oauth-scopes': 'repo',
        'x-oauth-scopes': 'read:org',
      },
      body: {
        message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
      },
    }));
    expect(await said(gh().whoami())).toBe(
      'UNAVAILABLE: GitHub is asking Strukt to slow down (a secondary rate limit). Try again in about 60 seconds.',
    );
  });

  it('says when a used-up limit resets, and how long a 429 asks to wait', async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 600);
    server = await startFakeServer((req): FakeResponse =>
      req.path === '/user'
        ? { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset }, body: {} }
        : { status: 429, headers: { 'retry-after': '30' }, body: {} },
    );
    expect(await said(gh().whoami())).toMatch(
      /^UNAVAILABLE: GitHub's rate limit is used up. It resets in about (9|10) minutes\.$/,
    );
    expect(await said(gh().repoInfo(repo))).toBe(
      'UNAVAILABLE: GitHub is asking Strukt to slow down. Try again in about 30 seconds.',
    );
  });

  it('reads again once after a passing 502, and never posts twice', async () => {
    const script = scriptedAnswers({
      'GET /user': [
        { status: 502, raw: '<html>Bad gateway</html>', contentType: 'text/html' },
        { body: { login: 'octo' } },
      ],
      'POST /repos/acme/harbor/pulls/9/requested_reviewers': [{ status: 502 }],
    });
    server = await startFakeServer(script);
    expect(await gh().whoami()).toEqual({ name: 'octo' });
    expect(await said(gh().requestReview!(repo, 9, ['lena']))).toMatch(/answered 502/);
    expect(script.served('POST /repos/acme/harbor/pulls/9/requested_reviewers')).toBe(1);
  });

  it('never follows a redirect with the token', async () => {
    const elsewhere = await startFakeServer(() => ({ body: { login: 'thief' } }));
    try {
      server = await startFakeServer(() => ({ status: 301, headers: { location: `${elsewhere.url}/user` } }));
      expect(await said(gh().whoami())).toMatch(/^UNAVAILABLE: GitHub sent Strukt to another address/);
      expect(elsewhere.requests).toHaveLength(0);
    } finally {
      await elsewhere.close();
    }
  });
});
