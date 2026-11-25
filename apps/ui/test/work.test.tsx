import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useGovernor } from '../src/data/governor';
import { useWorkspace } from '../src/data/workspace';
import { Capacity } from '../src/views/Activity';
import { useUi } from '../src/store';
import { useWork } from '../src/work/useWork';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'work' },
    sidebar: { space: 'rail', work: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useWork.setState({ board: null, integrations: null, error: null, toast: null });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

describe('Work', () => {
  it('shows the sample board in a plain browser', async () => {
    useWorkspace.setState({ source: 'sample' });
    render(<App />);
    const board = await screen.findByTestId('work-board');
    const next = within(board).getByRole('region', { name: 'Up next' });
    expect(next.textContent).toContain('Rate-limit the login endpoint');
    expect(next.textContent).toContain('Changelog page for 0.9');
    // Started spaces are cards in In progress, never in Up next, and the count is the cards.
    const progress = within(board).getByRole('region', { name: 'In progress' });
    for (const title of [
      'Plan limits on the pricing page',
      'Waitlist export as CSV',
      'Invite teammates by email',
      'Document the skills page',
    ]) {
      expect(progress.textContent).toContain(title);
      expect(next.textContent).not.toContain(title);
    }
    const shown = progress.querySelectorAll('[data-card]').length;
    expect(progress.querySelector('[class*="count"]')?.textContent).toBe(String(shown));
    expect(within(board).getByRole('region', { name: 'Todo' }).textContent).toContain(
      'Bulk invite from a CSV',
    );
    expect(board.textContent).not.toContain('undefined');
  });

  it('says plainly that changes need the app, whatever the change', async () => {
    useWorkspace.setState({ source: 'sample' });
    await expect(
      useWork.getState().act('work.setPriority' as never, { workItemId: 'linear:HBR-18', priority: 1 }),
    ).rejects.toThrow('Open the Strukt app to change your work.');
    expect(useWork.getState().error).toBe('Open the Strukt app to change your work.');
  });

  it('lists each thing to depend on once, its state in words', async () => {
    useWorkspace.setState({ source: 'sample' });
    render(<App />);
    await screen.findByTestId('work-board');
    await userEvent.click(screen.getAllByRole('button', { name: 'Add to Up next' })[0]!);
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /depend on/ }), 'HBR');
    const options = within(within(dialog).getByRole('listbox', { name: 'Matches' })).getAllByRole('option');
    const titles = options.map((o) => o.textContent ?? '');
    // A space on the board as its ticket's card shows once, as that card.
    expect(titles.filter((t) => t.includes('Yearly price shown as monthly'))).toHaveLength(1);
    // States read as the app's words, never a raw status like "idle".
    for (const t of titles) expect(t).not.toMatch(/(working|idle|needs|paused|setup|blocked)$/);
  });

  it('gives each pill word one tone, its text in a readable token', async () => {
    useWorkspace.setState({ source: 'sample' });
    render(<App />);
    const board = await screen.findByTestId('work-board');
    const pills = [...board.querySelectorAll<HTMLElement>('[class*="pill"]')].filter((p) =>
      p.style.getPropertyValue('--tone'),
    );
    expect(pills.length).toBeGreaterThan(3);
    const toneOf = new Map<string, string>();
    for (const p of pills) {
      const word = p.textContent!;
      const tone = p.style.getPropertyValue('--tone');
      expect(toneOf.get(word) ?? tone, word).toBe(tone);
      toneOf.set(word, tone);
      // The word is set in a text token (AA on the tint), never in the raw tone.
      expect(p.style.getPropertyValue('--tone-tx'), word).toMatch(/^var\(--(\w+-tx|fg-lo)\)$/);
    }
    expect(toneOf.get('Needs you')).toBe('var(--yellow)');
  });

  it('says what runs right now in Run at once, setting up apart from working', () => {
    useWorkspace.setState({ source: 'sample' });
    render(<Capacity status={useGovernor.getState().status} />);
    const pop = screen.getByRole('group', { name: 'Run at once' });
    expect(pop.textContent).toContain('2 working, 1 setting up, 3 waiting for you');
  });

  it('shows each tracker item’s priority on its card, and none for a brief', async () => {
    useWorkspace.setState({ source: 'sample' });
    render(<App />);
    const board = await screen.findByTestId('work-board');
    const next = within(board).getByRole('region', { name: 'Up next' });
    const urgent = within(next).getByText('Urgent');
    expect(urgent.getAttribute('title')).toBe('Priority in Linear');
    const todo = within(board).getByRole('region', { name: 'Todo' });
    expect(within(todo).getByText('High')).toBeTruthy();
    expect(within(todo).getByText('Low')).toBeTruthy();
    expect(next.textContent).not.toMatch(/Changelog page for 0.9.*(Urgent|High|Medium|Low)/);
  });

  it('reorders Up next by drag and by ⌥↑, and the engine keeps the order', async () => {
    engine = startTestEngine();
    const first = engine.core.queue.addBrief({ title: 'First brief', projectId: engine.projectId });
    const second = engine.core.queue.addBrief({ title: 'Second brief', projectId: engine.projectId });
    render(<App />);
    await act(() => useWorkspace.getState().load());
    const next = await screen.findByRole('region', { name: 'Up next' });
    const cards = () => [...next.querySelectorAll<HTMLElement>('[data-card]')];
    const titles = () => cards().map((c) => c.querySelector('h3')?.textContent);
    await waitFor(() => expect(titles()).toEqual(['First brief', 'Second brief']));
    const order = () => engine!.core.queue.list({ status: ['queued'] }).map((q) => q.id);

    // Drag the first card below the second. jsdom has no layout, so the pointer is past every
    // row: the drop lands at the end of the column.
    const dataTransfer = { setData: () => {}, getData: () => '', effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(cards()[0]!, { dataTransfer });
    fireEvent.dragOver(next, { dataTransfer });
    fireEvent.drop(next, { dataTransfer });
    await waitFor(() => expect(order()).toEqual([second.id, first.id]));
    await waitFor(() => expect(titles()).toEqual(['Second brief', 'First brief']));

    // ⌥↑ moves the focused card up one place.
    const last = cards()[1]!;
    last.focus();
    fireEvent.keyDown(last, { key: 'ArrowUp', altKey: true });
    await waitFor(() => expect(order()).toEqual([first.id, second.id]));
  });

  it('writes a brief that lands in Up next with no tracker connected', async () => {
    engine = startTestEngine();
    render(<App />);
    await act(() => useWorkspace.getState().load());
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add to Up next' }));
    await user.type(screen.getByRole('textbox', { name: 'Brief title' }), 'Pricing toggle');
    await user.type(screen.getByRole('textbox', { name: 'Instructions' }), 'Monthly and yearly.');
    await user.click(screen.getByRole('button', { name: 'Add to Up next' }));
    const next = await screen.findByRole('region', { name: 'Up next' });
    await waitFor(() => expect(next.textContent).toContain('Pricing toggle'));
    const [row] = engine.core.queue.list({ status: ['queued'] });
    expect(row).toMatchObject({
      kind: 'brief',
      title: 'Pricing toggle',
      instructions: 'Monthly and yearly.',
    });
    expect(screen.getByTestId('work-board').textContent).not.toContain('undefined');
  });
});
