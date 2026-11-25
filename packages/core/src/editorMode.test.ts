import { openDatabase, type Database } from '@strukt/db';
import { StruktError } from '@strukt/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from './index';

let database: Database;
let core: Core;
beforeEach(() => {
  database = openDatabase({ file: ':memory:' });
  core = createCore(database);
});
afterEach(() => database.close());

const project = (name = 'web') => core.projects.create({ repoPath: `/code/${name}`, name });
const space = (projectId: string, mode?: 'editor' | 'ai') =>
  core.spaces.create({
    projectId,
    title: 't',
    branch: `b-${Math.random()}`,
    base: 'main',
    ...(mode ? { mode } : {}),
  });

describe('editor.mode (ADR 0035)', () => {
  it('is Auto by default, and Auto keeps the editor on', () => {
    const p = project();
    const s = space(p.id);
    expect(core.editorMode.mode({ projectId: p.id })).toBe('auto');
    expect(core.editorMode.off({ spaceId: s.id })).toBe(false);
  });

  it('layers app < project < space like every setting', () => {
    const p = project();
    const other = project('api');
    const s = space(p.id);
    core.settings.set({ key: 'editor.mode', value: 'off' });
    expect(core.editorMode.off({ projectId: other.id })).toBe(true);
    core.settings.set({ key: 'editor.mode', value: 'on', scope: { scope: 'project', id: p.id } });
    expect(core.editorMode.off({ projectId: p.id })).toBe(false);
    expect(core.editorMode.off({ spaceId: s.id })).toBe(false);
    core.settings.set({ key: 'editor.mode', value: 'off', scope: { scope: 'space', id: s.id } });
    expect(core.editorMode.off({ spaceId: s.id })).toBe(true);
    expect(core.settings.explain({ spaceId: s.id }).find((r) => r.key === 'editor.mode')).toMatchObject({
      value: 'off',
      source: 'space',
      project: 'on',
      app: 'off',
    });
  });

  it('opens new spaces in AI mode and refuses Editor mode while it is off', () => {
    const p = project();
    core.settings.set({ key: 'editor.mode', value: 'off', scope: { scope: 'project', id: p.id } });
    const s = space(p.id, 'editor');
    expect(s.mode).toBe('ai');
    expect(() => core.spaces.setMode({ spaceId: s.id, mode: 'editor' })).toThrow(StruktError);
    expect(core.spaces.setMode({ spaceId: s.id, mode: 'ai' }).mode).toBe('ai');

    // Turned on again, the space can switch.
    core.settings.set({ key: 'editor.mode', value: 'auto', scope: { scope: 'project', id: p.id } });
    expect(core.spaces.setMode({ spaceId: s.id, mode: 'editor' }).mode).toBe('editor');
  });

  it('remembers a dismissed suggestion per project', () => {
    const p = project();
    const other = project('api');
    expect(core.editorMode.dismissed(p.id)).toBe(false);
    expect(core.editorMode.dismiss({ projectId: p.id })).toEqual({ dismissed: true });
    expect(core.editorMode.dismiss({ projectId: p.id })).toEqual({ dismissed: true });
    expect(core.editorMode.dismissed(p.id)).toBe(true);
    expect(core.editorMode.dismissed(other.id)).toBe(false);
  });

  it('refuses a bad value', () => {
    expect(() => core.settings.set({ key: 'editor.mode', value: 'sometimes' })).toThrow();
  });
});
