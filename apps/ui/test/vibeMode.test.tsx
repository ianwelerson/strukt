import { fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { describe, expect, it, vi } from 'vitest';
import { TimelineView } from '../src/ai/Timeline';
import type { Entry } from '../src/ai/types';
import { applyPrefs, usePrefs } from '../src/data/prefs';
import { setupSteps } from '../src/setup/Onboarding';

const entry = (
  seq: number,
  kind: Entry['kind'],
  text: string,
  data: Record<string, unknown> = {},
): Entry => ({
  seq,
  chapterId: 'ch1',
  turnId: seq < 10 ? 't1' : 't2',
  kind,
  text,
  data,
  at: 1_000 + seq,
});

const changed: Entry[] = [
  entry(1, 'user', 'Make the button blue'),
  entry(2, 'tool_use', 'Edit src/button.css', {
    id: 'e1',
    name: 'Edit',
    file: 'src/button.css',
    writes: true,
  }),
  entry(3, 'tool_result', 'ok', { toolUseId: 'e1', ok: true }),
  entry(4, 'assistant', 'The button is blue now.'),
];

describe('Vibe coder', () => {
  it('skips the editor import and the command line in setup', () => {
    const ids = (mode: 'developer' | 'vibe') => setupSteps({ ...DEFAULT_FEATURES }, mode).map((s) => s.id);
    expect(ids('developer')).toEqual(expect.arrayContaining(['mode', 'editor', 'cli']));
    expect(ids('vibe')).toContain('mode');
    expect(ids('vibe')).not.toContain('editor');
    expect(ids('vibe')).not.toContain('cli');
  });

  it('reads the mode from settings, ignoring values it does not know', () => {
    applyPrefs({ 'experience.mode': 'vibe' });
    expect(usePrefs.getState().mode).toBe('vibe');
    applyPrefs({ 'experience.mode': 'wizard' });
    expect(usePrefs.getState().mode).toBe('vibe');
    applyPrefs({ 'experience.mode': 'developer' });
    expect(usePrefs.getState().mode).toBe('developer');
  });

  it('offers to explain a turn that changed files, once it is over', () => {
    const explain = vi.fn();
    const { rerender } = render(
      <TimelineView entries={changed} live={null} agent="Claude" onExplain={explain} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Explain what changed' }));
    expect(explain).toHaveBeenCalledOnce();

    // Still working on that turn: no button yet.
    rerender(
      <TimelineView
        entries={changed}
        live={{ status: 'working', turnId: 't1' } as never}
        agent="Claude"
        onExplain={explain}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Explain what changed' })).toBeNull();
  });

  it('does not offer it after a turn that only read, or after you wrote again', () => {
    const read: Entry[] = [
      entry(1, 'user', 'What does the button do?'),
      entry(2, 'tool_use', 'Read src/button.tsx', { id: 'r1', name: 'Read', file: 'src/button.tsx' }),
      entry(4, 'assistant', 'It opens the menu.'),
    ];
    const { rerender } = render(
      <TimelineView entries={read} live={null} agent="Claude" onExplain={() => {}} />,
    );
    expect(screen.queryByRole('button', { name: 'Explain what changed' })).toBeNull();
    rerender(
      <TimelineView
        entries={[...changed, entry(11, 'user', 'And make it round')]}
        live={null}
        agent="Claude"
        onExplain={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Explain what changed' })).toBeNull();
  });
});
