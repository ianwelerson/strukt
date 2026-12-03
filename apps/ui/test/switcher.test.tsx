/**
 * ⌘K finds Work items and reviews as well as spaces and views (D2.4), on sample data, and
 * opens each where it lives.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useCodeReview } from '../src/codereview/useCodeReview';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { useWorkFocus } from '../src/work/focus';
import { useWork } from '../src/work/useWork';

beforeEach(() => {
  localStorage.clear();
  // Work scrolls the item it was asked to show into view; jsdom has no layout.
  Element.prototype.scrollIntoView ??= () => {};
  act(() => {
    useUi.setState({
      route: { view: 'help' },
      sidebar: {},
      peek: false,
      focus: false,
      switcherOpen: false,
      features: { ...DEFAULT_FEATURES },
      dialog: null,
    });
    useWorkspace.setState({ source: 'sample' });
    useWork.setState({ board: null });
    useCodeReview.setState({ selected: null, detail: null, list: null });
    useWorkFocus.setState({ id: null });
  });
});

const search = async (text: string) => {
  act(() => useUi.setState({ switcherOpen: true }));
  const box = await screen.findByRole('combobox', { name: 'Search or run a command' });
  await userEvent.clear(box);
  await userEvent.type(box, text);
  return within(screen.getByRole('listbox', { name: 'Results' }));
};

describe('switcher', () => {
  it('finds a Work item and shows it in Work', async () => {
    render(<App />);
    const results = await search('bulk invite');
    const row = await results.findByRole('option', { name: /Bulk invite from a CSV/ });
    expect(row.textContent).toContain('HBR-31, Todo');
    await userEvent.click(row);
    expect(useUi.getState().route).toEqual({ view: 'work' });
    // Work takes the item it was asked to show and focuses its card.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('HBR-31: Bulk invite from a CSV'),
    );
  });

  it('finds a review and opens it in Code Review', async () => {
    render(<App />);
    const results = await search('turbo');
    const row = await results.findByRole('option', { name: /Bump turbo to 2.12/ });
    expect(row.textContent).toContain('harbor/harbor #90');
    await userEvent.click(row);
    expect(useUi.getState().route).toEqual({ view: 'reviews' });
    await waitFor(() => expect(useCodeReview.getState().selected).toBe('r90'));
  });

  it('lists a space whose title you typed in full first', async () => {
    render(<App />);
    const spaces = useWorkspace.getState().spaces;
    const base = spaces[0]!;
    // A longer title that starts the same and sits in an earlier group.
    act(() =>
      useWorkspace.setState({
        spaces: [
          { ...base, id: 'long', title: `${base.title} 22`, status: 'working' },
          ...spaces.map((s) => (s.id === base.id ? { ...s, status: 'done' as const } : s)),
        ],
      }),
    );
    const results = await search(base.title);
    const first = (await results.findAllByRole('option'))[0]!;
    expect(first.textContent).toContain(base.title);
    expect(first.textContent).not.toContain(`${base.title} 22`);
  });

  it('leaves them out when their feature is off', async () => {
    act(() => useUi.setState({ features: { ...DEFAULT_FEATURES, work: false, reviews: false } }));
    render(<App />);
    const results = await search('turbo');
    expect(results.queryByRole('option')).toBeNull();
  });
});
