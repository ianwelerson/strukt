import { describe, expect, it } from 'vitest';
import type { Space } from '../src/data/sample';
import { trackLabel, trackOf } from '../src/data/track';

const space = (status: Space['status'], ci?: 'pending' | 'passing' | 'failing' | 'none') =>
  ({
    status,
    engine: { pr: { key: '#50' }, ...(ci ? { ci } : {}) },
  }) as unknown as Space;

describe('the step track', () => {
  it('puts a space with a PR at its PR step, its Checks red while the PR’s CI fails', () => {
    expect(trackOf(space('idle', 'failing'))).toEqual(['done', 'done', 'fail', 'done', 'now']);
    expect(trackLabel(space('idle', 'failing'))).toContain('checks failing');
  });

  it('shows Checks running while CI runs, and done once it passes', () => {
    expect(trackOf(space('review', 'pending'))[2]).toBe('run');
    expect(trackOf(space('review', 'passing'))[2]).toBe('done');
  });
});
