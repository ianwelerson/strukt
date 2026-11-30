import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { git } from '@strukt/git';
import { createFakeCodeHost, defaultFakeScript, type FakeScript } from '@strukt/providers/testing';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useCodeReview } from '../src/codereview/useCodeReview';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
let base: string | undefined;
const homeBefore = process.env.HOME;
const slow = { timeout: 10_000 };
const REMOTE = 'git@fakehost.invalid:acme/web.git';
const env = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

const REPORT = JSON.stringify({
  verdict: 'request_changes',
  headline: 'Works, but two things should change before merge.',
  summary: "The export isn't limited to admins.",
  holds: ['CSV quoting uses the shared helper'],
  findings: [
    {
      title: "Export isn't limited to admins",
      file: 'export.ts',
      line: 2,
      severity: 'high',
      detail: 'Any signed-in user can download emails.',
      comment: 'Could this use requireRole like the other admin routes?',
    },
    { title: 'No test for an empty list', file: 'export.test.ts', severity: 'low', detail: 'Add one.' },
  ],
  nits: ['exportCsv could be exportWaitlistCsv'],
  verified: ['Read middleware/auth.ts'],
});

const script: FakeScript = async function* (turn) {
  if (turn.message.text.startsWith('Review PR')) {
    yield { type: 'text', text: REPORT };
    return;
  }
  if (turn.session.options.instructions?.includes('answer questions')) {
    yield { type: 'text', text: "It's missing: the route only uses requireUser." };
    return;
  }
  yield* defaultFakeScript(turn);
};

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    features: { ...DEFAULT_FEATURES },
    spaceOverview: {},
    dialog: null,
  });
  useCodeReview.setState({
    list: null,
    showHidden: false,
    selected: null,
    detail: null,
    tab: 'overview',
    quote: null,
    file: null,
    error: null,
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
  process.env.HOME = homeBefore;
  if (base) rmSync(base, { recursive: true, force: true });
});

/** A repo whose remote the fake host owns, with PR #91 pushed to refs/pull/91/head. */
async function repo(): Promise<{ folder: string; sha: string }> {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-ui-cr-')));
  process.env.HOME = base;
  const run = (cwd: string, ...args: string[]) => git(args, { cwd, env: { ...env, HOME: base! } });
  const remote = path.join(base, 'remote.git');
  const folder = path.join(base, 'repo');
  const author = path.join(base, 'author');
  mkdirSync(folder);
  await run(base, 'init', '-q', '--bare', '-b', 'main', remote);
  writeFileSync(path.join(base, '.gitconfig'), `[url "${remote}"]\n\tinsteadOf = ${REMOTE}\n`);
  await run(folder, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(folder, 'README.md'), '# r\n');
  await run(folder, 'add', '.');
  await run(folder, 'commit', '-qm', 'init');
  await run(folder, 'remote', 'add', 'origin', REMOTE);
  await run(folder, 'push', '-q', 'origin', 'main');
  await run(base, 'clone', '-q', remote, author);
  await run(author, 'switch', '-q', '-c', 'feat/csv');
  writeFileSync(path.join(author, 'export.ts'), 'export const csv = 1;\nexport const open = true;\n');
  await run(author, 'add', '.');
  await run(author, 'commit', '-qm', 'Add CSV export');
  await run(author, 'push', '-q', 'origin', 'feat/csv', 'HEAD:refs/pull/91/head');
  return { folder, sha: (await run(author, 'rev-parse', 'HEAD')).trim() };
}

describe('Code Review', () => {
  it('lists a PR waiting for you, reviews it with AI, comments on a line, asks, and posts after a confirm', async () => {
    const { folder, sha } = await repo();
    const host = createFakeCodeHost();
    host.prs.push({
      repo: 'acme/web',
      number: 91,
      url: 'https://fakehost.invalid/acme/web/pull/91',
      title: 'Waitlist CSV export endpoint',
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
      comments: [
        {
          id: '1',
          author: 'lena-m',
          bot: false,
          body: 'Admins only see this button in the UI.',
          path: 'export.ts',
          line: 2,
          side: 'new',
          createdAt: new Date(),
        },
      ],
    });
    host.reviewRequests.push({
      repo: { host: 'fakehost', owner: 'acme', name: 'web' },
      number: 91,
      url: 'https://fakehost.invalid/acme/web/pull/91',
      title: 'Waitlist CSV export endpoint',
      author: 'lena-m',
      draft: false,
      updatedAt: new Date(),
    });
    engine = startTestEngine({
      folder,
      remoteUrl: REMOTE,
      codeHost: host,
      fake: { script },
      reviewsRoot: path.join(base!, 'reviews'),
    });
    engine.core.settings.set({ key: 'ai.provider', value: 'claude' });
    await engine.core.integrations.connect({ providerId: 'fakehost', method: 'none' });
    await engine.core.codeReview.sync();

    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().go({ view: 'reviews' }));
    await screen.findByRole('heading', { level: 1, name: 'Code Review' });

    // The list: project, number, verdict, size and checks; the sidebar counts it.
    const list = await screen.findByRole('navigation', { name: 'Pull requests waiting for you' }, slow);
    const row = await within(list).findByRole('button', { name: /Waitlist CSV export endpoint/ }, slow);
    // A PR nobody reviewed yet carries no pill: "Not reviewed" on every row says nothing.
    expect(within(row).queryByText('Not reviewed')).toBeNull();
    expect(within(row).getByText('lena-m')).toBeTruthy();
    expect(within(row).getByText('+2 −0')).toBeTruthy();
    expect(within(row).getByText('1 file')).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText('1 waiting')).toBeTruthy(), slow);

    // The header, and the checkout made when the PR opened.
    const main = screen.getByRole('region', { name: '#91 Waitlist CSV export endpoint' });
    expect(within(main).getByText(/wants to merge/)).toBeTruthy();
    expect(await within(main).findByText('checkout ready, 180 MB', {}, slow)).toBeTruthy();

    // Review with AI: verdict, F-numbered findings, what holds up, verified, nits.
    await userEvent.click(within(main).getAllByRole('button', { name: 'Review with AI' })[0]!);
    expect(
      await within(main).findByText('Works, but two things should change before merge.', {}, slow),
    ).toBeTruthy();
    expect(within(main).getAllByText('Request changes').length).toBeGreaterThan(0);
    expect(within(main).getByText('F1')).toBeTruthy();
    expect(within(main).getByText('export.ts:2')).toBeTruthy();
    expect(within(main).getByText('CSV quoting uses the shared helper')).toBeTruthy();
    expect(within(main).getByText('Read middleware/auth.ts')).toBeTruthy();
    expect(within(main).getByText('exportCsv could be exportWaitlistCsv')).toBeTruthy();
    expect(host.reviews).toEqual([]);

    // Files: the side-by-side diff, the existing thread, the draft comment from F1, a new one.
    await userEvent.click(within(main).getByRole('button', { name: 'See F1 and F2 in the files' }));
    expect(await within(main).findByText('export.ts', { selector: 'b' }, slow)).toBeTruthy();
    expect(await within(main).findByText('Admins only see this button in the UI.', {}, slow)).toBeTruthy();
    expect(within(main).getByText('pending (from F1)')).toBeTruthy();
    // Your comment's avatar is a mark that fits its circle, the name beside it says "You".
    const mine = within(main).getByText('pending (from F1)').closest('div')!.parentElement!;
    expect(mine.querySelector('[aria-hidden] svg')).toBeTruthy();
    expect(within(mine).getAllByText('You')).toHaveLength(1);
    // Each line number is a named control that says what clicking it does, on hover too.
    const line = within(main).getByRole('button', { name: 'Comment on line 1' });
    expect(line.getAttribute('title')).toBe('Comment on line 1');
    await userEvent.click(line);
    await userEvent.type(within(main).getByLabelText('Your comment on this line'), 'Nice name.');
    await userEvent.click(within(main).getByRole('button', { name: 'Add to review' }));
    expect(await within(main).findByText('Nice name.', {}, slow)).toBeTruthy();

    // Ask about this hunk: the chat opens with the lines quoted.
    await userEvent.click(within(main).getByRole('button', { name: 'Ask about this hunk' }));
    expect(await within(main).findByText(/Read-only review session/)).toBeTruthy();
    expect(within(main).getByText('export.ts:1–2')).toBeTruthy();
    await userEvent.type(within(main).getByLabelText('Ask about this PR'), 'Is the admin check missing?');
    await userEvent.click(within(main).getByRole('button', { name: 'Ask' }));
    expect(
      await within(main).findByText("It's missing: the route only uses requireUser.", {}, slow),
    ).toBeTruthy();

    // Draft review, then post after the confirm.
    await userEvent.click(within(main).getByRole('tab', { name: 'Draft review' }));
    expect(((await within(main).findByLabelText('General comment')) as HTMLTextAreaElement).value).toContain(
      '(F1)',
    );
    expect(within(main).getByText('Could this use requireRole like the other admin routes?')).toBeTruthy();
    // Grouped by file, each finding with its line link and what posts.
    expect(within(main).getByRole('group', { name: 'export.ts' })).toBeTruthy();
    expect(within(main).getByRole('list', { name: 'What gets posted' }).textContent).toContain(
      '2 line comments on 1 file',
    );
    await userEvent.click(within(main).getByRole('button', { name: 'Request changes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Request changes on #91?' });
    expect(within(dialog).getByText(/with the general comment and 2 inline comments/)).toBeTruthy();
    expect(within(dialog).getByText('feat/csv')).toBeTruthy();
    expect(within(dialog).getByText(sha.slice(0, 7))).toBeTruthy();
    expect(host.reviews).toEqual([]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Request changes' }));
    await waitFor(() => expect(host.reviews).toHaveLength(1), slow);
    expect(host.reviews[0]!.review).toMatchObject({ event: 'request_changes', commitSha: sha });
    expect(host.reviews[0]!.review.comments.map((c) => c.line)).toEqual([2, 1]);
    expect(await within(row).findByText('Changes requested', {}, slow)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  }, 60_000);

  it('adds a PR by link and hides it', async () => {
    const { folder, sha } = await repo();
    const host = createFakeCodeHost();
    host.prs.push({
      repo: 'acme/web',
      number: 91,
      url: 'https://fakehost.invalid/acme/web/pull/91',
      title: 'Bump turbo',
      state: 'open',
      draft: false,
      head: 'feat/csv',
      base: 'main',
      headSha: sha,
      checks: { state: 'failing', items: [] },
      review: 'none',
      mergeable: true,
      comments: [],
    });
    engine = startTestEngine({
      folder,
      remoteUrl: REMOTE,
      codeHost: host,
      reviewsRoot: path.join(base!, 'reviews'),
    });
    await engine.core.integrations.connect({ providerId: 'fakehost', method: 'none' });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().go({ view: 'reviews' }));
    expect(await screen.findByText('No PRs waiting for you', {}, slow)).toBeTruthy();
    // The header and the empty list name the action the same way, and so does its dialog.
    expect(screen.getAllByRole('button', { name: 'Review a PR by link' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Add (a PR )?by link$/ })).toBeNull();
    await userEvent.click(screen.getAllByRole('button', { name: 'Review a PR by link' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Review a PR by link' });
    await userEvent.type(
      within(dialog).getByLabelText('PR link'),
      'https://fakehost.invalid/acme/web/pull/91',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Review PR' }));
    const main = await screen.findByRole('region', { name: '#91 Bump turbo' }, slow);
    expect(within(main).getByText('● checks failing')).toBeTruthy();
    await userEvent.click(within(main).getByRole('button', { name: 'More for this PR' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Hide…' }));
    const hide = await screen.findByRole('dialog', { name: 'Hide #91?' });
    expect(within(hide).getByText(/removes its checkout/)).toBeTruthy();
    await userEvent.click(within(hide).getByRole('button', { name: 'Hide' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Show 1 hidden' }, slow));
    expect(await screen.findByRole('button', { name: /Bump turbo/ }, slow)).toBeTruthy();
  }, 40_000);

  it('holds a review posted offline in the Outbox', async () => {
    const { folder, sha } = await repo();
    const host = createFakeCodeHost();
    host.prs.push({
      repo: 'acme/web',
      number: 91,
      url: 'https://fakehost.invalid/acme/web/pull/91',
      title: 'Bump turbo',
      state: 'open',
      draft: false,
      head: 'feat/csv',
      base: 'main',
      headSha: sha,
      checks: { state: 'passing', items: [] },
      review: 'none',
      mergeable: true,
      comments: [],
    });
    const net = { up: true };
    engine = startTestEngine({
      folder,
      remoteUrl: REMOTE,
      codeHost: host,
      reviewsRoot: path.join(base!, 'reviews'),
      probe: async () => net.up,
    });
    await engine.core.integrations.connect({ providerId: 'fakehost', method: 'none' });
    const added = await engine.core.codeReview.addByLink({
      url: 'https://fakehost.invalid/acme/web/pull/91',
    });
    engine.core.codeReview.saveDraft({ codeReviewId: added.id, event: 'comment', body: 'Looks fine.' });
    net.up = false;
    await engine.core.travel.connectivity.check();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().go({ view: 'reviews' }));
    const main = await screen.findByRole('region', { name: '#91 Bump turbo' }, slow);
    await userEvent.click(within(main).getByRole('tab', { name: 'Draft review' }));
    await userEvent.click(await within(main).findByRole('button', { name: 'Post as comment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Comment on #91?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Comment' }));
    expect(await within(dialog).findByText(/waits in the Outbox/, {}, slow)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Open the Outbox' })).toBeTruthy();
    expect(host.reviews).toEqual([]);
    expect(engine.core.outbox.list({}).map((o) => o.kind)).toEqual(['post_review']);
  }, 40_000);

  it('is gone when the Code Review feature is off', async () => {
    engine = startTestEngine({});
    // The engine keeps which features are on; the window takes them when it connects.
    engine.core.settings.set({ key: 'features.reviews', value: false });
    useUi.setState({ features: { ...DEFAULT_FEATURES, reviews: false } });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    expect(screen.queryByRole('button', { name: /Code Review/ })).toBeNull();
  });
});
