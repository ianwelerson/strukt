/**
 * Home's snapshot names the tracker's priority of each Work item waiting for you, so a question
 * like "what should I do first?" can be answered from it.
 */
import type { Core } from '@strukt/core';
import { describe, expect, it } from 'vitest';
import { needsYou } from '../src/snapshot';

const card = (key: string, priority: { level: 'urgent' | 'high'; name: string } | null) => ({
  id: `c-${key}`,
  column: 'todo',
  title: `Fix ${key}`,
  provider: 'linear',
  key,
  workItemId: `linear:${key}`,
  spaceId: null,
  suggestion: null,
  cameBack: false,
  priority,
});

const core = {
  spaces: { list: () => [] },
  inbox: { list: () => [] },
  work: {
    board: () => ({ cards: [card('HBR-1', { level: 'urgent', name: 'Urgent' }), card('HBR-2', null)] }),
  },
} as unknown as Core;

describe('Home’s view of Work', () => {
  it('passes each item’s priority, and none for an item without one', () => {
    const { work } = needsYou({ core, features: (id) => id === 'work' });
    expect(work.map((w) => [w.key, w.priority])).toEqual([
      ['HBR-1', 'Urgent'],
      ['HBR-2', null],
    ]);
  });
});
