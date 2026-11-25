import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { shortResult, TimelineView } from '../src/ai/Timeline';
import type { Entry, Live } from '../src/ai/types';

const entry = (
  seq: number,
  kind: Entry['kind'],
  text: string,
  data: Record<string, unknown> = {},
  turnId = 't2',
): Entry => ({ seq, chapterId: 'ch1', turnId, kind, text, data, at: 1_000 + seq });

const live = (over: Partial<Live> = {}): Live => ({
  status: 'working',
  turnId: 't2',
  startedAt: Date.now() - 12_000,
  partial: '',
  activity: 'Run pnpm test',
  steps: 3,
  waiting: [],
  provider: 'claude',
  model: 'opus',
  effort: 'medium',
  context: { used: 1, window: 10, percent: 10 },
  suggestNewChapter: false,
  compactPending: false,
  sessionOpen: true,
  capabilities: { sendNow: false, compact: false, fork: false, effort: true },
  ...over,
});

const entries: Entry[] = [
  // An earlier turn: its work stays folded as before.
  entry(1, 'user', 'Look around', {}, 't1'),
  entry(2, 'tool_use', 'Read README.md', { id: 'a1', name: 'Read', file: 'README.md' }, 't1'),
  entry(3, 'tool_result', '# app', { toolUseId: 'a1', ok: true }, 't1'),
  entry(4, 'assistant', 'Done.', {}, 't1'),
  // The turn running now.
  entry(5, 'user', 'Fix the price'),
  entry(6, 'reasoning', 'The price is formatted twice.'),
  entry(7, 'tool_use', 'Edit src/price.ts', { id: 'b1', name: 'Edit', file: 'src/price.ts' }),
  entry(8, 'tool_result', 'Updated src/price.ts\nline two\nline three', { toolUseId: 'b1', ok: true }),
  entry(9, 'tool_use', 'Run pnpm lint', { id: 'b2', name: 'Bash' }),
  entry(10, 'tool_result', 'error  no-unused-vars', { toolUseId: 'b2', ok: false }),
  entry(11, 'tool_use', 'Run pnpm test', { id: 'b3', name: 'Bash' }),
];

describe('The working row', () => {
  it('is closed by default and says what the agent does now', () => {
    const { container } = render(<TimelineView entries={entries} live={live()} agent="Claude" />);
    const row = screen.getByRole('button', { name: /^Working/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.textContent).toContain('Run pnpm test');
    expect(row.textContent).toContain('3 steps');
    expect(row.textContent).toContain('12s');
    expect(screen.queryByRole('list', { name: 'Steps so far' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Run pnpm test');
    expect(container.textContent).not.toContain('undefined');
  });

  it("opens to this turn's steps with their results, the failure and the call still running", async () => {
    const { container } = render(<TimelineView entries={entries} live={live()} agent="Claude" />);
    await userEvent.click(screen.getByRole('button', { name: /^Working/ }));
    expect(screen.getByRole('button', { name: /^Working/ }).getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('list', { name: 'Steps so far' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'The price is formatted twice.',
      'Editsrc/price.tsUpdated src/price.ts+2 lines',
      'Run pnpm linterror  no-unused-vars',
      'Run pnpm test',
    ]);
    // The step still running has a spinner; finished ones a mark.
    expect(within(items[3]!).getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(within(items[1]!).queryByRole('img', { name: 'Running' })).toBeNull();
    // Only this turn: the earlier turn's step stays in its own fold.
    expect(list.textContent).not.toContain('README.md');
    expect(container.textContent).not.toContain('undefined');
  });

  it("doesn't fold this turn's steps above it while it runs, and folds them once it ends", () => {
    const { rerender } = render(<TimelineView entries={entries} live={live()} agent="Claude" />);
    expect(screen.getAllByRole('button', { name: /^Show the work/ })).toHaveLength(1);
    rerender(
      <TimelineView
        entries={entries}
        live={live({ status: 'idle', turnId: null, startedAt: null, activity: null })}
        agent="Claude"
      />,
    );
    expect(screen.getAllByRole('button', { name: /^Show the work/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Working/ })).toBeNull();
  });

  it('shows no toggle before the first step', () => {
    render(
      <TimelineView entries={entries.slice(0, 5)} live={live({ activity: null, steps: 0 })} agent="Claude" />,
    );
    expect(screen.queryByRole('button', { name: /^Working/ })).toBeNull();
    expect(screen.getByText('Working', { selector: 'b' })).toBeTruthy();
  });
});

describe('shortResult', () => {
  it('keeps the first line and counts the rest', () => {
    expect(shortResult('\n  first  \nsecond\n\nthird\n')).toEqual({ line: 'first', more: 2 });
    expect(shortResult('   \n')).toBeNull();
    expect(shortResult('x'.repeat(300))!.line).toHaveLength(160);
  });
});
