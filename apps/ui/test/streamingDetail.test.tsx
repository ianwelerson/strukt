import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TimelineView } from '../src/ai/Timeline';
import type { Entry } from '../src/ai/types';

const entry = (
  seq: number,
  kind: Entry['kind'],
  text: string,
  data: Record<string, unknown> = {},
): Entry => ({
  seq,
  chapterId: 'ch1',
  turnId: 't1',
  kind,
  text,
  data,
  at: 1_000 + seq,
});

const entries: Entry[] = [
  entry(1, 'user', 'Make the yearly price 10% off'),
  entry(2, 'reasoning', 'The price lives in one table. Change it there, then check the tests.'),
  entry(3, 'tool_use', 'Explore: where prices are set', { id: 'task1', name: 'Task' }),
  entry(4, 'reasoning', 'Search for the table first.', { parentId: 'task1' }),
  entry(5, 'tool_use', 'Search for price', { id: 'g1', name: 'Grep', parentId: 'task1' }),
  entry(6, 'tool_result', 'src/price.ts', { toolUseId: 'g1', ok: true, parentId: 'task1' }),
  entry(7, 'tool_use', 'Read src/price.ts', {
    id: 'r1',
    name: 'Read',
    file: 'src/price.ts',
    parentId: 'task1',
  }),
  entry(8, 'tool_result', 'export const yearly = 120;', { toolUseId: 'r1', ok: true, parentId: 'task1' }),
  entry(9, 'tool_result', 'Prices are set in src/price.ts.', { toolUseId: 'task1', ok: true }),
  entry(10, 'tool_use', 'Edit src/price.ts', {
    id: 'e1',
    name: 'Edit',
    file: 'src/price.ts',
    writes: true,
    diff: {
      file: 'src/price.ts',
      hunks: [
        {
          old: 'export const monthly = 10;\nexport const yearly = 120;\nexport const trial = 14;\n',
          new: 'export const monthly = 10;\nexport const yearly = 108;\nexport const trial = 14;\n',
        },
      ],
      added: 1,
      removed: 1,
    },
  }),
  entry(11, 'tool_result', 'ok', { toolUseId: 'e1', ok: true }),
  entry(12, 'assistant', 'The yearly price is now 108.'),
  entry(13, 'user', 'Why 108?'),
  entry(14, 'reasoning', 'Ten percent off 120 is 108.'),
  entry(15, 'assistant', '120 less 10% is 108.'),
];

describe('reasoning, subagents and diffs in the chat', () => {
  it('fold into the work, with a subagent’s steps under its call and the diff a click away', () => {
    const { container } = render(<TimelineView entries={entries} live={null} agent="Claude" />);
    // Two top-level calls: the subagent's steps don't count as the main thread's.
    const work = screen.getByRole('button', { name: /Show the work \(2 steps/ });
    // A turn that only thought shows its reasoning on its own.
    expect(screen.getByRole('button', { name: 'Show the reasoning' })).toBeTruthy();
    expect(screen.queryByText(/The price lives in one table/)).toBeNull();

    fireEvent.click(work);
    expect(
      screen.getByText('The price lives in one table. Change it there, then check the tests.'),
    ).toBeTruthy();
    const subagent = screen.getByText('Subagent (2 steps)').closest('div')!;
    expect(within(subagent).getByText('Search for the table first.')).toBeTruthy();
    expect(within(subagent).getByText('Search for price')).toBeTruthy();
    // A step with a file shows its verb and the file once, as the link.
    const read = [...subagent.querySelectorAll('[class*="stepRow"]')].find((r) =>
      r.textContent?.startsWith('Read'),
    )!;
    expect(read.textContent).toBe('Readsrc/price.ts');
    expect(within(read as HTMLElement).getByText('Read')).toBeTruthy();

    const change = screen.getByRole('button', { name: 'Show the change: 1 added, 1 removed' });
    expect(change.textContent).toBe('+1 −1');
    fireEvent.click(change);
    expect(change.getAttribute('aria-expanded')).toBe('true');
    const diff = container.querySelector('[class*="stepDiff"]')!;
    expect([...diff.querySelectorAll('[class*="stepHunk"] > div')].map((d) => d.textContent)).toEqual([
      '  export const monthly = 10;',
      '− export const yearly = 120;',
      '+ export const yearly = 108;',
      '  export const trial = 14;',
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Show the reasoning' }));
    expect(screen.getByText('Ten percent off 120 is 108.')).toBeTruthy();
    expect(container.textContent).not.toContain('undefined');
    expect(container.textContent).not.toContain('[object');
  });

  it('shows a subagent’s steps at the top when its call isn’t in the same fold', () => {
    render(
      <TimelineView
        entries={[
          entry(1, 'user', 'Go'),
          entry(2, 'tool_use', 'Search for price', { id: 'g1', name: 'Grep', parentId: 'gone' }),
        ]}
        live={null}
        agent="Claude"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Show the work \(1 step/ }));
    expect(screen.getByText('Search for price')).toBeTruthy();
  });

  it('names a step’s file once, as its link, with the verb and the counts', () => {
    const { container } = render(
      <TimelineView
        entries={[
          entry(1, 'tool_use', 'Read app/routes/pricing.tsx', {
            id: 'r',
            name: 'Read',
            file: 'app/routes/pricing.tsx',
          }),
          entry(2, 'tool_use', 'Edit app/routes/prici…', {
            id: 'e',
            name: 'Edit',
            file: 'app/routes/pricing.tsx',
            diff: {
              file: 'app/routes/pricing.tsx',
              hunks: [{ old: 'a\n', new: 'b\nc\n' }],
              added: 2,
              removed: 1,
            },
          }),
        ]}
        live={null}
        agent="Claude"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Show the work/ }));
    const rows = [...container.querySelectorAll('[class*="stepRow"]')].map((r) => r.textContent);
    expect(rows).toEqual(['Readapp/routes/pricing.tsx', 'Editapp/routes/pricing.tsx+2 −1']);
    expect(container.textContent).not.toContain('prici…');
  });

  it('ignores a diff it can’t read', () => {
    const { container } = render(
      <TimelineView
        entries={[entry(1, 'tool_use', 'Edit a.ts', { id: 'e', name: 'Edit', diff: { file: 'a.ts' } })]}
        live={null}
        agent="Claude"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Show the work/ }));
    expect(screen.queryByRole('button', { name: /Show the change/ })).toBeNull();
    expect(container.textContent).not.toContain('undefined');
  });
});
