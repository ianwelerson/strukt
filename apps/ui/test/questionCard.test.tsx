/** A question card's own answer: typed after Something else, and Esc goes back to the choices. */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { InboxCardView } from '../src/ai/InboxCards';
import type { InboxCardData } from '../src/ai/types';

const card: InboxCardData = {
  id: 'c1',
  kind: 'question',
  spaceId: 's1',
  title: 'Where should counters live?',
  body: '',
  options: [{ label: 'Redis' }, { label: 'Postgres' }],
  recommended: 0,
  detail: null,
  blocking: false,
  ref: null,
  state: 'open',
  answer: null,
  autoDecided: false,
  createdAt: 0,
};

describe('a question card', () => {
  it('goes back to Something else on Esc, keeping what you typed', async () => {
    const answer = vi.fn();
    render(<InboxCardView card={card} on={{ answer }} />);
    await userEvent.click(screen.getByRole('button', { name: /Something else/ }));
    const box = screen.getByRole('textbox', { name: 'Your answer' });
    await userEvent.type(box, 'In memory');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Your answer' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Something else/ }));
    expect((screen.getByRole('textbox', { name: 'Your answer' }) as HTMLInputElement).value).toBe(
      'In memory',
    );
    expect(answer).not.toHaveBeenCalled();
  });
});
