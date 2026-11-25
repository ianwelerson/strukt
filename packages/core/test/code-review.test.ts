import {
  createFakeCodeHost,
  createFakeSmallModel,
  defaultFakeScript,
  type FakeScript,
} from '@strukt/providers/testing';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_REVIEW_PROMPT } from '@strukt/shared';
import { draftFrom, parseReport, reportInstructions, verdictLabel } from '../src';
import { makeFixture, waitFor, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

type Host = ReturnType<typeof createFakeCodeHost>;

const REPORT = JSON.stringify({
  verdict: 'request_changes',
  headline: 'Works, but the export is open to everyone.',
  summary: 'The CSV loads every row and any signed-in user can call it.',
  holds: ['CSV quoting uses the shared helper'],
  findings: [
    {
      title: 'Export is not limited to admins',
      file: 'export.ts',
      line: 2,
      severity: 'high',
      detail: 'Use requireRole.',
      comment: 'Could this use requireRole like the other admin routes?',
    },
    { title: 'No test for an empty list', file: 'export.test.ts', severity: 'low', detail: 'Add one.' },
  ],
  nits: ['exportCsv could be exportWaitlistCsv'],
  verified: ['Read middleware/auth.ts'],
});

/** The fake agent: answers review prompts with a report and chat questions with a line. */
const agent: FakeScript = async function* (turn) {
  if (turn.message.text.startsWith('Review PR')) {
    yield { type: 'text', text: REPORT };
    return;
  }
  if (turn.session.options.instructions?.includes('answer questions')) {
    yield { type: 'text', text: `It's missing. (${turn.message.text.split('\n').at(-1)})` };
    return;
  }
  yield* defaultFakeScript(turn);
};

const request = (number: number, title = 'Waitlist CSV export') => ({
  repo: { host: 'fakehost', owner: 'acme', name: 'web' },
  number,
  url: `https://fakehost.invalid/acme/web/pull/${number}`,
  title,
  author: 'lena-m',
  draft: false,
  updatedAt: new Date(1_800_000_000_000 + number),
});

/** A PR on the remote: branch `feat/csv` with one commit, also at refs/pull/<n>/head. */
async function pushPr(fx: Fixture, number: number, files: Record<string, string> = {}): Promise<string> {
  const clone = path.join(fx.base, `author-${number}`);
  await fx.run(fx.base, 'clone', '-q', fx.remote, clone);
  await fx.run(clone, 'switch', '-q', '-c', 'feat/csv');
  const all = { 'export.ts': 'export const csv = 1;\nexport const open = true;\n', ...files };
  for (const [file, content] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(clone, file)), { recursive: true });
    writeFileSync(path.join(clone, file), content);
  }
  await fx.run(clone, 'add', '.');
  await fx.run(clone, 'commit', '-qm', 'Add CSV export');
  await fx.run(clone, 'push', '-q', 'origin', 'feat/csv', `HEAD:refs/pull/${number}/head`);
  return (await fx.run(clone, 'rev-parse', 'HEAD')).trim();
}

async function setup(opts: { connect?: boolean; small?: string; probe?: () => Promise<boolean> } = {}) {
  let host!: Host;
  const small = createFakeSmallModel(
    () => opts.small ?? '{"verdict":"approve","headline":"Fine.","issues":[]}',
  );
  f = await makeFixture({
    script: agent,
    codeHost: (host = createFakeCodeHost()),
    providers: (r) =>
      r.register(
        { kind: 'small_model', id: small.id, displayName: 'Small', auth: 'none', tested: true },
        small,
      ),
    core: () => ({
      codeReview: { checkoutRoot: path.join(process.env.HOME!, 'reviews'), measure: async () => 1234 },
      ...(opts.probe ? { connectivityProbe: opts.probe } : {}),
    }),
  });
  if (opts.connect !== false) await f.core.integrations.connect({ providerId: 'fakehost', method: 'none' });
  return { fx: f, host, small };
}

/** Adds PR #n to the fake host and to its review requests. */
async function addPr(fx: Fixture, host: Host, number: number) {
  const sha = await pushPr(fx, number);
  host.prs.push({
    repo: 'acme/web',
    number,
    url: `https://fakehost.invalid/acme/web/pull/${number}`,
    title: 'Waitlist CSV export',
    state: 'open',
    draft: false,
    head: 'feat/csv',
    base: 'main',
    headSha: sha,
    checks: { state: 'passing', items: [] },
    review: 'review_required',
    mergeable: true,
    author: 'lena-m',
    additions: 2,
    deletions: 0,
    changedFiles: 1,
    comments: [],
  });
  host.reviewRequests.push(request(number));
  return sha;
}

describe('review sync (D11.1)', () => {
  it('lists PRs waiting for you on connected hosts, matched to the project by repo', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    const [res] = await fx.core.codeReview.sync();
    expect(res).toMatchObject({ provider: 'fakehost', ok: true, count: 1 });
    const { items, hosts } = fx.core.codeReview.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      number: 91,
      title: 'Waitlist CSV export',
      repo: 'acme/web',
      projectId: fx.projectId,
      author: 'lena-m',
      head: 'feat/csv',
      base: 'main',
      checks: 'passing',
      additions: 2,
      verdict: { label: 'Not reviewed', tone: 'none' },
    });
    expect(hosts[0]).toMatchObject({ provider: 'fakehost', on: true, error: null, count: 1 });
  });

  it('reads nothing from hosts you did not connect, or with sync off', async () => {
    const { fx, host } = await setup({ connect: false });
    await addPr(fx, host, 91);
    expect(await fx.core.codeReview.sync()).toEqual([]);
    await fx.core.integrations.connect({ providerId: 'fakehost', method: 'none' });
    fx.core.settings.set({ key: 'review.syncOff', value: ['fakehost'] });
    expect(await fx.core.codeReview.sync()).toEqual([]);
    expect(fx.core.codeReview.list().hosts[0]?.on).toBe(false);
    // Check now still reads it.
    expect(await fx.core.codeReview.sync({}, true)).toHaveLength(1);
  });

  it('keeps the last list when the host fails, and says so', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    host.failNext('listReviewRequests', new Error('GitHub is down'));
    const [res] = await fx.core.codeReview.sync();
    expect(res).toMatchObject({ ok: false, error: 'GitHub is down' });
    expect(fx.core.codeReview.list().items).toHaveLength(1);
    expect(fx.core.codeReview.list().hosts[0]?.error).toBe('GitHub is down');
  });

  it('hides and shows a PR, and a hidden PR stays hidden across syncs', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    await fx.core.codeReview.hide({ codeReviewId: id });
    await fx.core.codeReview.sync();
    expect(fx.core.codeReview.list()).toMatchObject({ items: [], hiddenCount: 1 });
    expect(fx.core.codeReview.list({ hidden: true }).items[0]?.id).toBe(id);
    fx.core.codeReview.unhide({ codeReviewId: id });
    expect(fx.core.codeReview.list().items[0]?.id).toBe(id);
  });

  it('drops a PR that left the list and closed', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    host.reviewRequests.length = 0;
    host.prs[0]!.state = 'merged';
    await fx.core.codeReview.sync();
    expect(fx.core.codeReview.list().items).toEqual([]);
  });

  it('adds an open PR by link, and refuses closed PRs and links it cannot read', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    host.reviewRequests.length = 0;
    const added = await fx.core.codeReview.addByLink({ url: 'https://fakehost.invalid/acme/web/pull/91' });
    expect(added).toMatchObject({ number: 91, source: 'link', requested: false, projectId: fx.projectId });
    // Still listed after a sync, though no one asked you.
    await fx.core.codeReview.sync();
    expect(fx.core.codeReview.list().items.map((i) => i.number)).toEqual([91]);
    host.prs[0]!.state = 'closed';
    await expect(
      fx.core.codeReview.addByLink({ url: 'https://fakehost.invalid/acme/web/pull/91' }),
    ).rejects.toThrow(/closed/);
    await expect(fx.core.codeReview.addByLink({ url: 'https://example.invalid/a/b/pull/1' })).rejects.toThrow(
      /isn't a pull request link/,
    );
  });
});

describe('checkouts (D11.2)', () => {
  it("checks the PR's head out as a detached worktree of your clone, counted by the governor", async () => {
    const { fx, host } = await setup();
    const sha = await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    // Before any checkout, it says to check the PR out, not that one is under way.
    await expect(fx.core.codeReview.files({ codeReviewId: id })).rejects.toThrow(
      'Check out the PR first to see its files.',
    );
    const r = await fx.core.codeReview.prepare(id);
    expect(r.checkoutState).toBe('ready');
    expect(r.checkout).toMatchObject({ sha, clone: fx.repo, bytes: 1234 });
    expect(existsSync(path.join(r.checkout!.path, 'export.ts'))).toBe(true);
    expect((await fx.run(r.checkout!.path, 'rev-parse', 'HEAD')).trim()).toBe(sha);
    // Detached: no branch is checked out there.
    expect((await fx.run(r.checkout!.path, 'branch', '--show-current')).trim()).toBe('');
    expect(fx.core.codeReview.governed()).toEqual([
      { id, projectId: fx.projectId, title: 'Review #91', status: 'review_checkout' },
    ]);
    const files = await fx.core.codeReview.files({ codeReviewId: id });
    expect(files).toEqual([{ path: 'export.ts', status: 'added', added: 2, deleted: 0, viewed: false }]);
  });

  it('removes the checkout when you hide the PR or it closes', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    const folder = (await fx.core.codeReview.prepare(id)).checkout!.path;
    await fx.core.codeReview.hide({ codeReviewId: id });
    expect(existsSync(folder)).toBe(false);
    expect(await fx.run(fx.repo, 'worktree', 'list')).not.toContain(folder);
    expect(fx.core.codeReview.governed()).toEqual([]);

    fx.core.codeReview.unhide({ codeReviewId: id });
    const again = (await fx.core.codeReview.prepare(id)).checkout!.path;
    host.reviewRequests.length = 0;
    host.prs[0]!.state = 'closed';
    await fx.core.codeReview.sync();
    expect(existsSync(again)).toBe(false);
  });

  it('updates the checkout when the PR moves on', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    await fx.core.codeReview.prepare(id);
    const clone = path.join(fx.base, 'author-91');
    writeFileSync(path.join(clone, 'more.ts'), 'export const more = 2;\n');
    await fx.run(clone, 'add', '.');
    await fx.run(clone, 'commit', '-qm', 'More');
    await fx.run(clone, 'push', '-q', '-f', 'origin', 'HEAD:feat/csv', 'HEAD:refs/pull/91/head');
    const next = (await fx.run(clone, 'rev-parse', 'HEAD')).trim();
    host.prs[0]!.headSha = next;
    const r = await fx.core.codeReview.prepare(id);
    expect(r.checkout?.sha).toBe(next);
    expect((await fx.core.codeReview.files({ codeReviewId: id })).map((x) => x.path)).toEqual([
      'export.ts',
      'more.ts',
    ]);
  });
});

describe('AI review (D11.3)', () => {
  it('writes a report with a verdict, numbered findings, nits and verified, and starts a draft', async () => {
    const { fx, host } = await setup();
    const sha = await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    const started = fx.core.codeReview.review({ codeReviewId: id });
    expect(started.status).toBe('running');
    await fx.core.codeReview.idle();
    const d = fx.core.codeReview.get({ codeReviewId: id });
    expect(d.report).toMatchObject({
      status: 'done',
      sha,
      verdict: 'request_changes',
      label: 'Request changes',
      headline: 'Works, but the export is open to everyone.',
      holds: ['CSV quoting uses the shared helper'],
      nits: ['exportCsv could be exportWaitlistCsv'],
      verified: ['Read middleware/auth.ts'],
    });
    expect(d.report!.findings.map((x) => [x.id, x.severity, x.file, x.line])).toEqual([
      ['F1', 'high', 'export.ts', 2],
      ['F2', 'low', 'export.test.ts', undefined],
    ]);
    expect(d.verdict).toMatchObject({ label: 'Request changes', from: 'full' });
    expect(d.draft).toMatchObject({
      event: 'request_changes',
      comments: [
        {
          path: 'export.ts',
          line: 2,
          side: 'new',
          findingId: 'F1',
          include: true,
          body: 'Could this use requireRole like the other admin routes?',
        },
      ],
    });
    expect(d.draft!.body).toContain('(F1)');
    // The session was read-only, in the checkout, and marked with the review's id.
    const session = [...fx.fake.sessions.values()].find((s) => s.options.cwd === d.checkout.path)!;
    expect(session.readOnly).toBe(true);
    expect(session.options.env).toEqual({ STRUKT_SPACE_ID: id });
  });

  it('reviews with your review prompt from Settings, keeping the read-only rules and the report format', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    fx.core.settings.set({ key: 'review.prompt', value: 'Focus on **accessibility** only.' });
    fx.core.codeReview.review({ codeReviewId: id });
    await fx.core.codeReview.idle();
    const d = fx.core.codeReview.get({ codeReviewId: id });
    expect(d.report).toMatchObject({ status: 'done', verdict: 'request_changes' });
    const session = [...fx.fake.sessions.values()].find((s) => s.options.cwd === d.checkout.path)!;
    const said = session.options.instructions ?? '';
    expect(said).toContain('Focus on **accessibility** only.');
    expect(said).not.toContain(DEFAULT_REVIEW_PROMPT);
    expect(said).toContain('never comment on the host');
    expect(said).toContain('Answer with one JSON object');
    // Empty is the built-in prompt.
    expect(reportInstructions('  ')).toContain(DEFAULT_REVIEW_PROMPT);
  });

  it('keeps your edited draft when the review runs again', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    fx.core.codeReview.review({ codeReviewId: id });
    await fx.core.codeReview.idle();
    fx.core.codeReview.saveDraft({ codeReviewId: id, body: 'My own words.' });
    fx.core.codeReview.review({ codeReviewId: id });
    await fx.core.codeReview.idle();
    expect(fx.core.codeReview.get({ codeReviewId: id }).draft?.body).toBe('My own words.');
  });

  it('pre-reviews with the small model, one at a time, only with memory to spare', async () => {
    let roomy = false;
    const small = createFakeSmallModel(
      () =>
        '{"verdict":"request_changes","headline":"Two likely problems.","issues":["Open to everyone","Loads all rows"]}',
    );
    let host!: Host;
    f = await makeFixture({
      script: agent,
      codeHost: (host = createFakeCodeHost()),
      providers: (r) =>
        r.register(
          { kind: 'small_model', id: small.id, displayName: 'Small', auth: 'none', tested: true },
          small,
        ),
      core: () => ({
        codeReview: {
          checkoutRoot: path.join(process.env.HOME!, 'reviews'),
          measure: async () => null,
          canPreReview: () => roomy,
        },
      }),
    });
    const fx = f;
    await fx.core.integrations.connect({ providerId: 'fakehost', method: 'none' });
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    // Off by default.
    expect(await fx.core.codeReview.preReviewNext()).toBeNull();
    fx.core.settings.set({ key: 'review.preReview', value: true });
    expect(await fx.core.codeReview.preReviewNext()).toBeNull();
    roomy = true;
    const id = await fx.core.codeReview.preReviewNext();
    expect(id).toBeTruthy();
    expect(small.requests[0]!.prompt).toContain('export const csv');
    expect(fx.core.codeReview.list().items[0]!.verdict).toEqual({
      label: '2 issues',
      tone: 'warn',
      from: 'pre',
    });
    // Already pre-reviewed at this head: nothing more to do.
    expect(await fx.core.codeReview.preReviewNext()).toBeNull();
    // An automatic pre-review counts as Strukt's own work in usage.
    expect(fx.core.calls.list({ kinds: ['model'] })[0]).toMatchObject({
      name: 'pre-review',
      purpose: 'strukt',
      outcome: 'ok',
    });
  });

  it('reads a report and turns it into a draft', () => {
    const p = parseReport(`Here you go: ${REPORT}`);
    expect(p.findings[0]).toMatchObject({ id: 'F1', comment: expect.stringContaining('requireRole') });
    const d = draftFrom('crr_1', p, 5);
    expect(d).toMatchObject({ event: 'request_changes', reportId: 'crr_1', editedAt: 5 });
    expect(d.body).toBe(
      'Thanks, this is close. One thing before merge: export is not limited to admins (F1).',
    );
    expect(verdictLabel('pre', 'approve', 0)).toBe('Looks good');
    expect(verdictLabel('pre', 'comment', 1)).toBe('1 issue');
    expect(() => parseReport('no json')).toThrow(/no report/);
  });
});

describe('files, threads and draft comments (D11.4)', () => {
  it('shows a file diff, the host threads grouped by line, and your new line comments', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    host.prs[0]!.comments.push(
      {
        id: '1',
        author: 'lena-m',
        bot: false,
        body: 'Admins only see the button.',
        path: 'export.ts',
        line: 2,
        side: 'new',
        createdAt: new Date(1),
      },
      {
        id: '2',
        author: 'tomasz-k',
        bot: false,
        body: 'Still callable though.',
        path: 'export.ts',
        line: 2,
        replyTo: '1',
        createdAt: new Date(2),
      },
      { id: '3', author: 'ci[bot]', bot: true, body: 'Coverage 91%', createdAt: new Date(3) },
    );
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    await fx.core.codeReview.prepare(id);
    const { diff } = await fx.core.codeReview.fileDiff({ codeReviewId: id, path: 'export.ts' });
    expect(diff).toContain('+export const open = true;');
    await expect(fx.core.codeReview.fileDiff({ codeReviewId: id, path: 'README.md' })).rejects.toThrow(
      /isn't changed/,
    );
    await expect(fx.core.codeReview.fileDiff({ codeReviewId: id, path: '../etc/passwd' })).rejects.toThrow();
    const t = await fx.core.codeReview.threads({ codeReviewId: id });
    expect(t.threads).toEqual([
      expect.objectContaining({
        path: 'export.ts',
        line: 2,
        side: 'new',
        comments: [expect.objectContaining({ id: '1' }), expect.objectContaining({ id: '2' })],
      }),
    ]);
    expect(t.conversation.map((c) => c.author)).toEqual(['ci[bot]']);

    let d = fx.core.codeReview.addComment({
      codeReviewId: id,
      path: 'export.ts',
      line: 2,
      body: 'Use requireRole?',
    });
    const c = d.draft!.comments[0]!;
    expect(c).toMatchObject({ path: 'export.ts', line: 2, side: 'new', include: true });
    d = fx.core.codeReview.updateComment({ codeReviewId: id, commentId: c.id, include: false });
    expect(d.draft!.comments[0]!.include).toBe(false);
    d = fx.core.codeReview.removeComment({ codeReviewId: id, commentId: c.id });
    expect(d.draft!.comments).toEqual([]);
    const viewed = await fx.core.codeReview.markViewed({ codeReviewId: id, path: 'export.ts', viewed: true });
    expect(viewed[0]!.viewed).toBe(true);
  });
});

describe('review chat (D11.5)', () => {
  it('answers in a read-only session in the checkout, quoting the lines you picked', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    fx.core.codeReview.ask({
      codeReviewId: id,
      text: 'Is the admin check missing?',
      quote: { path: 'export.ts', from: 1, to: 2, text: 'export const open = true;' },
    });
    expect(fx.core.codeReview.messages({ codeReviewId: id }).answering).toBe(true);
    await fx.core.codeReview.idle();
    const { messages, answering } = fx.core.codeReview.messages({ codeReviewId: id });
    expect(answering).toBe(false);
    expect(messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'Is the admin check missing?'],
      ['assistant', "It's missing. (Is the admin check missing?)"],
    ]);
    expect(messages[0]!.quote).toMatchObject({ path: 'export.ts', from: 1, to: 2 });
    const session = [...fx.fake.sessions.values()].find((s) =>
      s.options.instructions?.includes('answer questions'),
    )!;
    expect(session.readOnly).toBe(true);
    expect(session.received[0]!.text).toContain('About export.ts lines 1-2');
    // The second question goes to the same session.
    fx.core.codeReview.ask({ codeReviewId: id, text: 'And the tests?' });
    await fx.core.codeReview.idle();
    expect(session.received).toHaveLength(2);
    // Each answer's tokens and cost count in usage, as Strukt's own review work.
    const report = await fx.core.usage.report();
    const chat = report.tree.review.items.find((r) => r.kind === 'Review chat')!;
    expect(chat.tokens).toBeGreaterThan(0);
    expect(chat.costUsd).toBeGreaterThan(0);
  });

  it('allows tests only when you turn it on, and never when Settings say never', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    expect((await fx.core.codeReview.allowTests({ codeReviewId: id, allow: true })).allowTests).toBe(true);
    fx.core.settings.set({ key: 'review.runTests', value: 'never' });
    expect(fx.core.codeReview.get({ codeReviewId: id }).allowTests).toBe(false);
    await expect(fx.core.codeReview.allowTests({ codeReviewId: id, allow: true })).rejects.toThrow(
      /turned off/,
    );
  });
});

describe('posting (D11.6)', () => {
  it('posts only what you confirm: the verdict, summary and the ticked line comments', async () => {
    const { fx, host } = await setup();
    const sha = await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    fx.core.codeReview.review({ codeReviewId: id });
    await fx.core.codeReview.idle();
    // The AI review never posts anything by itself.
    expect(host.reviews).toEqual([]);
    expect(host.calls.some((c) => c.method === 'postReview')).toBe(false);
    fx.core.codeReview.addComment({ codeReviewId: id, path: 'export.ts', line: 1, body: 'Nice name.' });
    // A confirm is part of the input; nothing posts without it.
    await expect(
      fx.core.codeReview.post({ codeReviewId: id, event: 'approve', confirmed: false as unknown as true }),
    ).rejects.toThrow();
    const d = await fx.core.codeReview.post({ codeReviewId: id, event: 'request_changes', confirmed: true });
    expect(host.reviews).toHaveLength(1);
    expect(host.reviews[0]!.review).toMatchObject({
      event: 'request_changes',
      commitSha: sha,
      comments: [
        {
          path: 'export.ts',
          line: 2,
          side: 'new',
          body: 'Could this use requireRole like the other admin routes?',
        },
        { path: 'export.ts', line: 1, side: 'new', body: 'Nice name.' },
      ],
    });
    expect(d.posted).toMatchObject({ event: 'request_changes', comments: 2, sha });
    expect(d.verdict).toEqual({ label: 'Changes requested', tone: 'warn', from: 'posted' });
    expect(d.draft).toBeNull();
    // It stays in the list after the host drops the request.
    host.reviewRequests.length = 0;
    await fx.core.codeReview.sync();
    expect(fx.core.codeReview.list().items[0]?.verdict.label).toBe('Changes requested');
  });

  it('needs a summary to request changes, and approves with none', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    await fx.core.codeReview.prepare(id);
    await expect(
      fx.core.codeReview.post({ codeReviewId: id, event: 'request_changes', confirmed: true }),
    ).rejects.toThrow(/summary/);
    await fx.core.codeReview.post({ codeReviewId: id, event: 'approve', confirmed: true });
    expect(host.reviews[0]!.review).toMatchObject({ event: 'approve', body: '', comments: [] });
  });

  it('waits in the Outbox while offline and posts once from your Send', async () => {
    const net = { up: true };
    const { fx, host } = await setup({ probe: async () => net.up });
    const sha = await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    await fx.core.codeReview.prepare(id);
    fx.core.codeReview.addComment({ codeReviewId: id, path: 'export.ts', line: 1, body: 'Nice name.' });
    net.up = false;
    await fx.core.travel.connectivity.check();
    expect(fx.core.travel.offline()).toBe(true);

    const held = await fx.core.codeReview.post({ codeReviewId: id, event: 'approve', confirmed: true });
    expect(held.queued).toMatchObject({
      kind: 'post_review',
      state: 'waiting',
      title: 'Approve #91',
      detail: 'Waitlist CSV export. 1 line comment, on Fake code host.',
    });
    expect(held.posted).toBeNull();
    expect(host.calls.some((c) => c.method === 'postReview')).toBe(false);
    // Asked again, it's the same item with the newest details.
    fx.core.codeReview.saveDraft({ codeReviewId: id, body: 'One question inline.' });
    const again = await fx.core.codeReview.post({ codeReviewId: id, event: 'comment', confirmed: true });
    expect(again.queued).toMatchObject({ id: held.queued!.id, title: 'Comment on #91' });
    // Sending while still offline is refused and nothing posts.
    await expect(fx.core.outbox.send({ id: held.queued!.id })).rejects.toThrow(/offline/);

    net.up = true;
    await fx.core.travel.connectivity.check();
    await fx.core.travel.connectivity.check();
    // Coming back posts nothing by itself.
    expect(host.reviews).toEqual([]);
    const sent = await fx.core.outbox.send({ id: held.queued!.id, again: true });
    expect(sent.state).toBe('sent');
    expect(host.reviews).toHaveLength(1);
    expect(host.reviews[0]!.review).toMatchObject({
      event: 'comment',
      body: 'One question inline.',
      commitSha: sha,
      comments: [{ path: 'export.ts', line: 1, body: 'Nice name.' }],
    });
    expect(fx.core.codeReview.get({ codeReviewId: id }).posted).toMatchObject({ event: 'comment' });
    expect((await fx.core.outbox.send({ id: held.queued!.id })).state).toBe('sent');
    expect(host.reviews).toHaveLength(1);
  });

  it('uploads images where the host takes them', async () => {
    const { fx, host } = await setup();
    await addPr(fx, host, 91);
    await fx.core.codeReview.sync();
    const id = fx.core.codeReview.list().items[0]!.id;
    const out = await fx.core.codeReview.attachImage({
      codeReviewId: id,
      name: 'shot.png',
      contentType: 'image/png',
      data: Buffer.from('png-bytes').toString('base64'),
    });
    expect(out).toEqual({
      url: 'https://fakehost.invalid/images/shot.png',
      markdown: '![shot.png](https://fakehost.invalid/images/shot.png)',
    });
    await waitFor(() => host.calls.some((c) => c.method === 'uploadImage'));
  });
});
