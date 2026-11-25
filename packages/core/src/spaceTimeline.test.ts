import { openDatabase, type Database } from '@strukt/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, describeSpaceEvent, type Core } from './index';

let database: Database;
let core: Core;
beforeEach(() => {
  database = openDatabase({ file: ':memory:' });
  core = createCore(database);
});
afterEach(() => database.close());

let n = 0;
const newSpace = () => {
  const name = `web${++n}`;
  const p = core.projects.create({ repoPath: `/code/${name}`, name });
  return core.spaces.create({
    projectId: p.id,
    title: 'Rate limit',
    branch: `b-${Math.random()}`,
    base: 'main',
  });
};
const append = (spaceId: string, type: string, data: Record<string, string | number | boolean> = {}) =>
  database.events.append({ type, subjectType: 'space', subjectId: spaceId, data });

describe('space timeline', () => {
  it('tells what happened to one space, newest first, in plain words', () => {
    const s = newSpace();
    const other = newSpace();
    append(s.id, 'checks.started');
    append(s.id, 'checks.finished', { status: 'passed', sha: 'a1f9c02aaaa' });
    append(s.id, 'governor.froze', { label: 'Test watcher' });
    append(s.id, 'governor.resumed', { label: 'Test watcher' });
    append(s.id, 'pr.opened', { number: 12, draft: true });
    append(other.id, 'pr.opened', { number: 99 });
    const moments = core.spaces.timeline({ spaceId: s.id });
    expect(moments.map((m) => m.text)).toEqual([
      'Opened draft PR #12',
      'Resumed Test watcher',
      'Paused Test watcher to free memory',
      'Checks passed at a1f9c02',
      'Space created',
    ]);
    expect(moments[2]!.tone).toBe('warn');
  });

  it('reads past many untold events and keeps to the limit', () => {
    const s = newSpace();
    for (let i = 0; i < 400; i++) append(s.id, 'ai.turn_ended');
    append(s.id, 'pr.marked_ready');
    expect(core.spaces.timeline({ spaceId: s.id }).map((m) => m.text)).toEqual([
      'PR marked ready for review',
      'Space created',
    ]);
    for (let i = 0; i < 5; i++) append(s.id, 'space.pushed', { sha: `abcdef${i}` });
    expect(core.spaces.timeline({ spaceId: s.id, limit: 3 })).toHaveLength(3);
  });

  it('tells a merge and the iteration that follows it', () => {
    const say = (type: string, data: Record<string, string | number>) =>
      describeSpaceEvent({ seq: 1, at: 0, type, subjectType: 'space', subjectId: 's', data })?.text;
    expect(say('pr.merged', { number: 12 })).toBe('#12 merged');
    expect(
      say('space.iteration_started', { iteration: 2, branch: 'feat-x-2', previousBranch: 'feat-x' }),
    ).toBe('Iteration 2 started on feat-x-2');
    expect(say('space.iteration_started', { iteration: 2, branch: 'feat-x', previousBranch: 'feat-x' })).toBe(
      'Iteration 2 started',
    );
  });

  it('never uses semicolons in what it tells', () => {
    const texts = [
      'space.created',
      'checks.finished',
      'review.finished',
      'chapter.started',
      'governor.killed',
      'space.renamed',
    ].map(
      (type) =>
        describeSpaceEvent({ seq: 1, at: 0, type, subjectType: 'space', subjectId: 's', data: {} })?.text,
    );
    for (const t of texts) expect(t ?? '').not.toContain(';');
  });
});
