/**
 * The editor setting through the API (ADR 0035): Off starts no editor server and opens no
 * frame, Auto suggests Off from the project's files, and the suggestion can be dismissed.
 */
import { eq, spaces } from '@strukt/db';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { errorCodeOf } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let d: TestDaemon;
let repo: string;
beforeEach(async () => {
  d = await startTestDaemon();
  repo = mkdtempSync(join(tmpdir(), 'strukt-editor-mode-'));
});
afterEach(async () => {
  await d.close();
  rmSync(repo, { recursive: true, force: true });
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

function spaceWithFolder(projectId: string, branch = 'fix') {
  const space = d.core.spaces.create({ projectId, title: 'Fix login', branch, base: 'main' });
  d.database.db
    .update(spaces)
    .set({ worktreePath: `/code/spaces/${branch}` })
    .where(eq(spaces.id, space.id))
    .run();
  return space;
}

describe('editor off', () => {
  it('starts no editor server or frame for a project with the editor off', async () => {
    const { api } = d.client();
    const project = d.core.projects.create({ repoPath: repo, name: 'svc' });
    const space = spaceWithFolder(project.id);
    await api.settings.set.mutate({
      key: 'editor.mode',
      value: 'off',
      scope: { scope: 'project', id: project.id },
    });

    const refused = await rejection(api.editor.open.mutate({ spaceId: space.id }));
    expect(errorCodeOf(refused)).toBe('CONFLICT');
    expect((refused as Error).message).toMatch(/^Editor off for this project/);
    // Warming skips it: no space could open an editor.
    expect(await api.editor.warm.mutate()).toEqual({ running: false });
    expect(d.editorCalls).toEqual([]);
    expect((await api.editor.status.query()).state).toBe('stopped');

    // The window reads it from the space list and shows the space in AI mode.
    const listed = await api.spaces.list.query({});
    expect(listed.find((s) => s.id === space.id)).toMatchObject({ editorOff: true });
    expect(
      errorCodeOf(await rejection(api.spaces.setMode.mutate({ spaceId: space.id, mode: 'editor' }))),
    ).toBe('CONFLICT');
  });

  it('opens the editor again once a space or its project turns it on', async () => {
    const { api } = d.client();
    const project = d.core.projects.create({ repoPath: repo, name: 'svc' });
    const space = spaceWithFolder(project.id);
    await api.settings.set.mutate({ key: 'editor.mode', value: 'off' });
    expect((await api.spaces.list.query({}))[0]).toMatchObject({ editorOff: true });

    // A space's own value wins over the app's (ADR 0012).
    await api.settings.set.mutate({
      key: 'editor.mode',
      value: 'on',
      scope: { scope: 'space', id: space.id },
    });
    expect((await api.spaces.list.query({}))[0]).toMatchObject({ editorOff: false });
    expect(await api.editor.warm.mutate()).toEqual({ running: true });
    expect(await api.editor.open.mutate({ spaceId: space.id })).toMatchObject({ spaceId: space.id });
    expect(d.editorCalls).toEqual(['start', 'start']);
  });
});

describe('editor.fit', () => {
  it('suggests Off in Auto when no language has editor tooling, until dismissed', async () => {
    const { api } = d.client();
    writeFileSync(join(repo, 'pyproject.toml'), '[project]\nname = "svc"\ndependencies = ["fastapi"]\n');
    const project = d.core.projects.create({ repoPath: repo, name: 'svc' });

    const fit = await api.editor.fit.query({ projectId: project.id });
    expect(fit).toEqual({
      projectId: project.id,
      mode: 'auto',
      source: 'default',
      off: false,
      languages: [{ id: 'python', label: 'Python', tier: 'limited', from: 'pyproject.toml' }],
      suggestOff: true,
      dismissed: false,
      note: true,
    });
    // Only a suggestion: nothing turned off.
    expect(d.core.editorMode.off({ projectId: project.id })).toBe(false);

    expect(await api.editor.dismissOffSuggestion.mutate({ projectId: project.id })).toEqual({
      dismissed: true,
    });
    expect(await api.editor.fit.query({ projectId: project.id })).toMatchObject({
      suggestOff: true,
      dismissed: true,
      note: false,
    });
  });

  it('shows no note with tooling, with On, or with Off', async () => {
    const { api } = d.client();
    writeFileSync(join(repo, 'pyproject.toml'), '[project]\nname = "svc"\n');
    writeFileSync(join(repo, 'package.json'), '{"devDependencies":{"typescript":"6.0.0"}}');
    const project = d.core.projects.create({ repoPath: repo, name: 'svc' });
    const fit = await api.editor.fit.query({ projectId: project.id });
    expect(fit.languages.map((l) => l.id).sort()).toEqual(['javascript', 'python', 'typescript']);
    expect(fit).toMatchObject({ suggestOff: false, note: false });

    rmSync(join(repo, 'package.json'));
    for (const value of ['on', 'off'] as const) {
      await api.settings.set.mutate({
        key: 'editor.mode',
        value,
        scope: { scope: 'project', id: project.id },
      });
      expect(await api.editor.fit.query({ projectId: project.id })).toMatchObject({
        mode: value,
        source: 'project',
        off: value === 'off',
        suggestOff: true,
        note: false,
      });
    }
  });

  it('refuses a project that is not there', async () => {
    const { api } = d.client();
    expect(errorCodeOf(await rejection(api.editor.fit.query({ projectId: 'nope' })))).toBe('NOT_FOUND');
    expect(errorCodeOf(await rejection(api.editor.dismissOffSuggestion.mutate({ projectId: 'nope' })))).toBe(
      'NOT_FOUND',
    );
  });
});
