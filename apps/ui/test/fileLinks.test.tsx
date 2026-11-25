import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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
  entry(1, 'user', 'Explain the price'),
  entry(2, 'tool_use', 'Read src/price.ts', { id: 'r1', name: 'Read', file: 'src/price.ts' }),
  entry(3, 'tool_result', 'export const price = 10;', { toolUseId: 'r1', ok: true }),
  entry(4, 'tool_use', 'mcp__reports__write', { id: 'm1', name: 'mcp__reports__write' }),
  entry(5, 'tool_result', 'reports/usage.md', { toolUseId: 'm1', ok: true, file: 'reports/usage.md' }),
  entry(6, 'tool_use', 'Read /etc/hosts', { id: 'r2', name: 'Read', file: '/etc/hosts' }),
  entry(
    7,
    'assistant',
    'The price lives in `src/price.ts`, the report in `reports/usage.md`. `other.ts` is new.',
  ),
];

describe("files a space's chat names", () => {
  it('open in the editor from the message and from the steps', () => {
    const open = vi.fn();
    const { container } = render(
      <TimelineView entries={entries} live={null} agent="Claude" onOpenFile={open} />,
    );
    // Code in the message that names a file the steps read or wrote.
    fireEvent.click(screen.getByRole('button', { name: 'src/price.ts' }));
    expect(open).toHaveBeenLastCalledWith('src/price.ts');
    fireEvent.click(screen.getByRole('button', { name: 'reports/usage.md' }));
    expect(open).toHaveBeenLastCalledWith('reports/usage.md');
    // Code that names no known file stays text.
    expect(screen.queryByRole('button', { name: 'other.ts' })).toBeNull();
    // The steps: a call's file and an MCP tool's file result; never a file outside the space.
    fireEvent.click(screen.getByRole('button', { name: /Show the work/ }));
    const steps = container.querySelector('ul')!;
    const names = [...steps.querySelectorAll('button')].map((b) => b.textContent);
    expect(names).toEqual(['src/price.ts', 'reports/usage.md']);
    expect(container.textContent).not.toContain('undefined');
  });

  it('stay text in a chat that has no editor', () => {
    render(<TimelineView entries={entries} live={null} agent="Claude" />);
    expect(screen.queryByRole('button', { name: 'src/price.ts' })).toBeNull();
    expect(screen.getByText('src/price.ts').tagName).toBe('CODE');
  });
});
