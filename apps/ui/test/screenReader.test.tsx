/**
 * Screen reader structure: headings go down one level at a time on Work and in a space's AI
 * view, and the conversation says out loud when a card waits on you or a turn ends.
 */
import { act, render, screen } from '@testing-library/react';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { announcement } from '../src/ai/Announce';
import type { Timeline } from '../src/ai/types';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { useWork } from '../src/work/useWork';

const slow = { timeout: 4000 };

/** Every heading level in order, failing on a skip (h1 straight to h3). */
function skips(root: HTMLElement): string[] {
  const out: string[] = [];
  let last = 0;
  for (const h of root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const level = Number(h.tagName[1]);
    if (last && level > last + 1) out.push(`h${last} to h${level}: ${h.textContent}`);
    last = level;
  }
  return out;
}

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    sidebar: { space: 'expanded' },
    focus: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useWork.setState({ board: null, integrations: null, error: null, toast: null });
  useWorkspace.setState({ source: 'sample', needsYou: {} });
});

describe('screen reader structure', () => {
  it('steps Work down from the title to columns to cards', async () => {
    act(() => useUi.getState().go({ view: 'work' }));
    render(<App />);
    const board = await screen.findByTestId('work-board');
    expect(screen.getByRole('heading', { level: 2, name: 'In progress' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Waitlist export as CSV' })).toBeTruthy();
    expect(skips(board.closest('main') ?? document.body)).toEqual([]);
  });

  it('gives the AI view a conversation heading and a live region', async () => {
    act(() => useUi.getState().go({ space: 'waitlist' }));
    render(<App />);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Conversation with Claude' }, slow),
    ).toBeTruthy();
    const live = (await screen.findAllByTestId('announce'))[0]!;
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toMatch(
      /^2 cards need you\. Claude asks: Where should rate-limit counters live\?$/,
    );
  });

  it('says what changed in plain words', () => {
    const live = { status: 'idle' } as Timeline['live'];
    expect(announcement({ live, cards: [] }, 'Claude')).toBe('Claude finished its turn');
    expect(announcement({ live: { ...live, status: 'working' }, cards: [] }, 'Claude')).toBe(
      'Claude is working',
    );
    expect(announcement(null, 'Claude')).toBe('');
  });
});
