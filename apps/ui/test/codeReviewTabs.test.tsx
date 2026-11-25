import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeReviewView } from '../src/codereview/CodeReview';
import { sampleRead } from '../src/codereview/sample';
import { useCodeReview } from '../src/codereview/useCodeReview';
import { useUi } from '../src/store';

/** Every tab and dialog of Code Review on the mock's sample, with the engine's writes recorded. */
let write: ReturnType<typeof vi.fn>;
let overrides: Record<string, unknown>;
let hold: Promise<void> | null;

const clean = () => expect(document.body.textContent).not.toMatch(/undefined|NaN|\[object Object\]/);

beforeEach(() => {
  overrides = {};
  hold = null;
  write = vi.fn().mockResolvedValue({});
  const query = async (path: string, input: unknown) => {
    if (hold) await hold;
    return path in overrides ? overrides[path] : sampleRead(path, input);
  };
  (window as unknown as { strukt: unknown }).strukt = { query, write };
  useUi.setState({ route: { view: 'reviews' }, features: { ...DEFAULT_FEATURES }, dialog: null });
  useCodeReview.setState({
    list: null,
    showHidden: false,
    selected: null,
    detail: null,
    tab: 'overview',
    quote: null,
    file: null,
    fileLine: null,
    error: null,
  });
});
afterEach(() => {
  delete (window as unknown as { strukt?: unknown }).strukt;
});

async function openPr(): Promise<HTMLElement> {
  render(<CodeReviewView />);
  return screen.findByRole('region', { name: '#91 Waitlist CSV export endpoint' });
}

const tab = (main: HTMLElement, name: string) =>
  userEvent.click(within(main).getByRole('tab', { name: new RegExp(`^${name}`) }));

describe('Code Review tabs', () => {
  it('shows skeletons while the list loads', async () => {
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    render(<CodeReviewView />);
    expect(screen.getByRole('status', { name: 'Loading the PRs waiting for you' })).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Loading the PR' })).toBeTruthy();
    clean();
    act(() => release());
    expect(await screen.findByRole('region', { name: '#91 Waitlist CSV export endpoint' })).toBeTruthy();
  });

  it('puts Update checkout before one primary action, the rest in More', async () => {
    const main = await openPr();
    const head = within(main).getByRole('button', { name: 'Post review' });
    expect(head.className).toMatch(/primary/);
    await userEvent.click(within(main).getByRole('button', { name: 'Update the checkout' }));
    await waitFor(() => expect(write).toHaveBeenCalledWith('codeReview.checkout', { codeReviewId: 'r91' }));
    await userEvent.click(within(main).getByRole('button', { name: 'More for this PR' }));
    const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
    expect(items).toEqual([
      'Open on GitHub',
      'Review again with AI',
      'Post as comment…',
      'Request changes…',
      'Approve…',
      'Hide…',
    ]);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Hide…' }));
    const hide = await screen.findByRole('dialog', { name: 'Hide #91?' });
    expect(within(hide).getByText('/reviews/91')).toBeTruthy();
    expect(within(hide).getByText(/180 MB/)).toBeTruthy();
    expect(within(hide).getByText('feat/waitlist-export')).toBeTruthy();
    expect(write).not.toHaveBeenCalledWith('codeReview.hide', expect.anything());
    clean();
  });

  it('shows the overview and opens a finding at its line in Files', async () => {
    const main = await openPr();
    expect(within(main).getByText('Works, but two things should change before merge.')).toBeTruthy();
    await userEvent.click(
      within(main).getByRole('button', { name: 'apps/api/src/routes/waitlist-export.ts:18' }),
    );
    expect(useCodeReview.getState()).toMatchObject({
      tab: 'files',
      file: 'apps/api/src/routes/waitlist-export.ts',
      fileLine: 18,
    });
    expect(
      await within(main).findByText('Admins only see this button in the UI, so I kept the check simple.'),
    ).toBeTruthy();
    expect(within(main).getByText('1 of 6 viewed')).toBeTruthy();
    expect(within(main).getByRole('radio', { name: 'Side by side' })).toBeTruthy();
    clean();
  });

  it('says when a PR has no changed files, and offers the host', async () => {
    overrides['codeReview.files'] = [];
    const main = await openPr();
    await tab(main, 'Files');
    expect(await within(main).findByText('No changed files')).toBeTruthy();
    expect(within(main).getAllByRole('button', { name: 'Open on GitHub' }).length).toBe(1);
    clean();
  });

  it('says when the chat has no questions yet', async () => {
    overrides['codeReview.messages'] = { messages: [], answering: false };
    const main = await openPr();
    await tab(main, 'Chat');
    expect(await within(main).findByText('No questions yet')).toBeTruthy();
    await userEvent.click(within(main).getByRole('button', { name: 'Quote lines from Files' }));
    expect(useCodeReview.getState().tab).toBe('files');
    clean();
  });

  it('drafts the review: verdict, findings by file or severity, edit, drop and keep', async () => {
    const main = await openPr();
    await tab(main, 'Draft review');
    expect(within(main).getByText(/Opus 5.5/)).toBeTruthy();
    const file = within(main).getByRole('group', { name: 'apps/api/src/routes/waitlist-export.ts' });
    expect(within(file).getByText('F1')).toBeTruthy();
    expect(within(file).getByText('F2')).toBeTruthy();
    expect(within(main).getByRole('group', { name: 'apps/api/test/waitlist-export.test.ts' })).toBeTruthy();
    expect(within(main).getAllByText('Posted on this line')).toHaveLength(2);
    expect(within(main).getByRole('list', { name: 'What gets posted' }).textContent).toContain(
      '2 line comments on 1 file',
    );

    await userEvent.click(within(main).getByRole('radio', { name: 'By severity' }));
    expect(within(main).getByRole('group', { name: 'High' })).toBeTruthy();
    expect(within(main).getByRole('group', { name: 'Low' })).toBeTruthy();

    await userEvent.click(within(main).getByRole('button', { name: "Drop Export isn't limited to admins" }));
    expect(write).toHaveBeenCalledWith('codeReview.updateComment', {
      codeReviewId: 'r91',
      commentId: 'c_f2',
      include: false,
    });
    await userEvent.click(within(main).getByRole('button', { name: 'Keep No test for an empty waitlist' }));
    expect(write).toHaveBeenCalledWith('codeReview.saveDraft', {
      codeReviewId: 'r91',
      body: expect.stringContaining(
        '- No test for an empty waitlist. Should return only the header row. (F3)',
      ),
    });
    await userEvent.click(
      within(main).getByRole('button', { name: 'Edit Loads every waitlist row into memory' }),
    );
    const box = within(main).getByLabelText('Edit the comment for F1');
    await userEvent.clear(box);
    await userEvent.type(box, 'Stream it, please.');
    await userEvent.click(within(main).getByRole('button', { name: 'Save' }));
    expect(write).toHaveBeenCalledWith('codeReview.updateComment', {
      codeReviewId: 'r91',
      commentId: 'c_f1',
      body: 'Stream it, please.',
      include: true,
    });
    clean();
  });

  it('asks before posting, with the PR, branch, commit and every comment that posts', async () => {
    const main = await openPr();
    await tab(main, 'Draft review');
    for (const [button, title, action] of [
      ['Post as comment', 'Comment on #91?', 'Comment'],
      ['Request changes', 'Request changes on #91?', 'Request changes'],
      ['Approve', 'Approve on #91?', 'Approve'],
    ] as const) {
      await userEvent.click(within(main).getByRole('button', { name: button }));
      const dialog = await screen.findByRole('dialog', { name: title });
      expect(within(dialog).getByText('harbor/harbor #91')).toBeTruthy();
      expect(within(dialog).getByText('feat/waitlist-export')).toBeTruthy();
      expect(within(dialog).getByText('a1b2c3d')).toBeTruthy();
      expect(within(dialog).getByRole('list', { name: 'Inline comments to post' }).children).toHaveLength(2);
      expect(within(dialog).getByText(/From your GitHub account/)).toBeTruthy();
      if (action === 'Approve') expect(within(dialog).getByText(/Approving doesn't merge/)).toBeTruthy();
      else expect(within(dialog).queryByText(/Approving doesn't merge/)).toBeNull();
      clean();
      expect(write).not.toHaveBeenCalledWith('codeReview.post', expect.anything());
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    }
  });

  it('offers a review where there is none yet', async () => {
    render(<CodeReviewView />);
    await screen.findByRole('region', { name: '#91 Waitlist CSV export endpoint' });
    act(() => useCodeReview.getState().select('r93'));
    const main = await screen.findByRole('region', { name: '#93 Column WIP limits' });
    await tab(main, 'Draft review');
    expect(within(main).getByText('Pre-review only: Looks good')).toBeTruthy();
    expect(within(main).getByText('No line comments yet')).toBeTruthy();
    expect(within(main).queryByRole('radio', { name: 'By severity' })).toBeNull();
    clean();
  });
});

describe('add by link', () => {
  it('sends nothing on Enter until the link is one, and says plainly when the engine is away', async () => {
    render(<CodeReviewView />);
    await userEvent.click(await screen.findByRole('button', { name: 'Review a PR by link' }));
    const field = await screen.findByRole('textbox', { name: 'PR link' });
    await userEvent.type(field, 'not a link{Enter}');
    expect(write).not.toHaveBeenCalledWith('codeReview.addByLink', expect.anything());
    expect(screen.queryByRole('alert')).toBeNull();

    delete (window as unknown as { strukt?: unknown }).strukt;
    await userEvent.clear(field);
    await userEvent.type(field, 'https://github.com/harbor/harbor/pull/7{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Open Strukt connected to its engine to do that.',
    );
    clean();
  });
});

describe('hidden PRs', () => {
  it('lists as many hidden PRs as Show N hidden promises', async () => {
    render(<CodeReviewView />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show 1 hidden' }));
    const hidden = await screen.findByRole('navigation', { name: 'Hidden pull requests' });
    expect(await within(hidden).findByText('Try a new lint preset')).toBeTruthy();
    expect(within(hidden).queryByText('Nothing hidden')).toBeNull();
    clean();
  });
});
