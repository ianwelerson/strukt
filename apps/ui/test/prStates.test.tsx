/**
 * A space's PR in its words: Draft PR, PR open, PR approved, Changes requested, Merged and
 * Closed, from the PR the engine last polled, in the sidebar row, the bar's pill, Where it stands,
 * Home and Work.
 */
import { render, screen, within } from '@testing-library/react';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import type { PrSummary, Space } from '../src/data/sample';
import {
  groupOfState,
  prStateOf,
  reviewStateOf,
  spaceState,
  STATE_TONE_OF,
  STATE_WORD,
  stateWithPr,
} from '../src/data/spaceState';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';

const PR: PrSummary = {
  number: 48,
  url: 'https://fakehost.invalid/acme/board/pull/48',
  state: 'open',
  draft: false,
  review: 'none',
  checks: 'passing',
};
const engine = (prStatus: PrSummary | null): NonNullable<Space['engine']> => ({
  status: 'in_review',
  base: 'main',
  stackedOn: null,
  environmentId: null,
  worktreePath: '/tmp/touch',
  portStart: null,
  setupStep: null,
  setupError: null,
  createdAt: 0,
  pr: prStatus ? { key: `#${prStatus.number}`, url: prStatus.url } : null,
  ci: prStatus?.checks ?? null,
  prStatus,
});
const inReview = (prStatus: PrSummary | null): Pick<Space, 'status' | 'engine'> => ({
  status: 'review',
  engine: engine(prStatus),
});

describe('a blocked space', () => {
  it('waits for your check when its branch changes sealed files, else its setup failed', () => {
    const review = { sha: 'abc', base: 'main', files: ['.vscode/settings.json'] };
    const blocked = { status: 'blocked' as const };
    expect(spaceState({ ...blocked, engine: { sealedReview: review } as Space['engine'] })).toBe('check');
    expect(spaceState({ ...blocked, engine: { sealedReview: null } as Space['engine'] })).toBe('failed');
    expect(STATE_WORD.check).toBe('Check the branch');
    expect(groupOfState('check')).toBe('needs');
  });
});

describe('the PR states', () => {
  it('read the PR: closed or merged, changes requested, a draft, approved, or open', () => {
    expect(prStateOf({ ...PR, draft: true })).toBe('draft');
    expect(prStateOf(PR)).toBe('pr');
    expect(prStateOf({ ...PR, review: 'review_required' })).toBe('pr');
    expect(prStateOf({ ...PR, review: 'approved' })).toBe('approved');
    expect(prStateOf({ ...PR, review: 'changes_requested' })).toBe('changes');
    expect(prStateOf({ ...PR, state: 'merged' })).toBe('merged');
    expect(prStateOf({ ...PR, state: 'closed' })).toBe('closed');
    // Changes requested comes before a draft, a draft before approved.
    expect(prStateOf({ ...PR, draft: true, review: 'changes_requested' })).toBe('changes');
    expect(prStateOf({ ...PR, draft: true, review: 'approved' })).toBe('draft');
    // Without the PR (sample data) the space is a plain open PR.
    expect(prStateOf(null)).toBe('pr');
  });

  it('have their words, tones and groups', () => {
    const words = (['draft', 'pr', 'approved', 'changes', 'merged', 'closed'] as const).map((s) => [
      STATE_WORD[s],
      STATE_TONE_OF[s],
    ]);
    expect(words).toEqual([
      ['Draft PR', 'blue'],
      ['PR open', 'blue'],
      ['PR approved', 'green'],
      ['Changes requested', 'orange'],
      ['Merged', 'green'],
      ['Closed', 'muted'],
    ]);
    expect(['draft', 'pr', 'approved', 'changes'].map((s) => groupOfState(s as 'pr'))).toEqual([
      'review',
      'review',
      'review',
      'review',
    ]);
    // Closed without merging: what happens next is yours, so it groups under Needs you.
    expect(groupOfState('closed')).toBe('needs');
    expect(groupOfState('merged')).toBe('done');
  });

  it("say the PR's number where a line has room", () => {
    const line = (pr: PrSummary) => {
      const space = inReview(pr);
      return stateWithPr(space, spaceState(space));
    };
    expect(line({ ...PR, draft: true })).toBe('Draft PR #48');
    expect(line(PR)).toBe('PR #48 open');
    expect(line({ ...PR, review: 'approved' })).toBe('PR #48 approved');
    expect(line({ ...PR, review: 'changes_requested' })).toBe('Changes requested on #48');
    expect(line({ ...PR, state: 'closed' })).toBe('PR #48 closed');
  });

  it('keep the status word where the engine sent no PR', () => {
    expect(reviewStateOf(inReview(null))).toBeNull();
    expect(reviewStateOf({ status: 'working', engine: engine(PR) })).toBeNull();
    expect(reviewStateOf(inReview({ ...PR, review: 'approved' }))).toBe('approved');
  });
});

describe('a space in review, on screen', () => {
  let spaces: Space[];
  let needsYou: Record<string, number>;
  beforeEach(() => {
    localStorage.clear();
    window.innerWidth = 1440;
    spaces = useWorkspace.getState().spaces;
    needsYou = useWorkspace.getState().needsYou;
    useUi.setState({
      route: { view: 'home' },
      sidebar: {},
      navGroup: 'project',
      navScope: 'all',
      closedGroups: [],
      closedProjects: [],
      peek: false,
      focus: false,
      narrow: false,
      spaceOverview: {},
      features: { ...DEFAULT_FEATURES },
      hiddenNav: [],
    });
  });
  afterEach(() => useWorkspace.setState({ spaces, needsYou }));

  const withPr = (pr: PrSummary) =>
    useWorkspace.setState({
      spaces: spaces.map((s) => (s.id === 'touch' ? { ...s, status: 'review', engine: engine(pr) } : s)),
    });
  const row = () =>
    within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', {
      name: /^Touch drag between columns/,
    });
  const mark = (el: HTMLElement) => el.querySelector('[role="img"]')?.getAttribute('aria-label');

  const cases: [PrSummary, string, string][] = [
    [{ ...PR, draft: true }, 'Draft PR', 'Draft PR #48'],
    [PR, 'PR open', 'PR #48 open'],
    [{ ...PR, review: 'approved' }, 'PR approved', 'PR #48 approved'],
    [{ ...PR, review: 'changes_requested' }, 'Changes requested', 'Changes requested on #48'],
    [{ ...PR, state: 'closed' }, 'Closed', 'PR #48 closed'],
  ];

  it.each(cases)('says %# in the sidebar row and the bar', (pr, word, line) => {
    withPr(pr);
    useUi.setState({ route: { space: 'touch' } });
    render(<App />);
    expect(mark(row())).toBe(word);
    expect(row().textContent).toContain(line);
    const bar = screen.getByRole('banner');
    expect(bar.textContent).toContain(line);
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('says Check the branch for a space waiting on your check of sealed files', () => {
    const review = { sha: 'abc1234def', base: 'main', files: ['.vscode/settings.json'] };
    useWorkspace.setState({
      spaces: spaces.map((s) =>
        s.id === 'touch'
          ? { ...s, status: 'blocked', engine: { ...engine(null), status: 'blocked', sealedReview: review } }
          : s,
      ),
    });
    useUi.setState({ route: { space: 'touch' }, spaceOverview: { touch: true } });
    render(<App />);
    expect(mark(row())).toBe('Check the branch');
    expect(row().textContent).not.toContain('Setup failed');
    expect(screen.getByRole('banner').textContent).toContain('Check the branch');
    expect(document.body.textContent).toContain('Check before opening');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('says the PR’s word in Where it stands', () => {
    const now = (pr: PrSummary) => {
      withPr(pr);
      useUi.setState({ route: { space: 'touch' }, spaceOverview: { touch: true } });
      const { unmount } = render(<App />);
      const text = screen.getByRole('region', { name: 'Where it stands' }).textContent ?? '';
      unmount();
      return text;
    };
    expect(now({ ...PR, draft: true })).toMatch(/NowDraft PR.*Waits onReviewers and CI/);
    expect(now(PR)).toMatch(/NowIn review/);
    expect(now({ ...PR, review: 'approved' })).toMatch(/NowPR approved.*Waits onYou/);
    expect(now({ ...PR, review: 'changes_requested' })).toMatch(/NowChanges requested/);
    expect(now({ ...PR, state: 'closed' })).toMatch(/NowClosed/);
  });

  it('groups a closed PR under Needs you, with its word, and counts it there everywhere', () => {
    useWorkspace.setState({ needsYou: {} });
    useUi.setState({ route: { space: 'touch' } });
    const { unmount } = render(<App />);
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    const needsBefore = Number.parseInt(
      within(status).getByTitle('Spaces that need you').textContent ?? '0',
      10,
    );
    unmount();

    withPr({ ...PR, state: 'closed' });
    useUi.setState({ route: { space: 'touch' }, navGroup: 'state' });
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const needs = within(nav).getByRole('group', { name: 'Needs you' });
    const closed = within(needs).getByRole('button', { name: /^Touch drag between columns/ });
    expect(closed.textContent).toContain('PR #48 closed');
    expect(mark(closed)).toBe('Closed');
    const review = within(nav).queryByRole('group', { name: 'In review' });
    expect(review ? within(review).queryByText('Touch drag between columns') : null).toBeNull();
    const after = within(screen.getByRole('contentinfo', { name: 'Status' }));
    expect(after.getByTitle('Spaces that need you').textContent).toBe(`${needsBefore + 1} Needs you`);
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('says it on Home’s spaces', () => {
    withPr({ ...PR, review: 'approved' });
    render(<App />);
    const list = screen.getByRole('region', { name: 'Spaces' });
    expect(within(list).getByText('Touch drag between columns')).toBeTruthy();
    expect(within(list).getByText('PR approved')).toBeTruthy();
  });

  it('says it on Work’s In review card', () => {
    withPr({ ...PR, draft: true });
    useUi.setState({ route: { view: 'work' } });
    render(<App />);
    const card = screen.getByRole('article', { name: /Touch drag between columns/ });
    expect(card.textContent).toContain('Draft PR');
    expect(card.textContent).not.toContain('In review');
  });
});
