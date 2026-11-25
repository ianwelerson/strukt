import { describe, expect, it } from 'vitest';
import { draftOf, repoFilesOf, stepsOf } from '../src/settings/workflows/model';

describe('workflow screen helpers', () => {
  it('names the project settings file as the engine does', () => {
    // As appKeyOf and projectFileOf in @strukt/shared name them.
    expect(repoFilesOf('.').settings).toBe('project.json');
    expect(repoFilesOf('apps/web').settings).toBe('apps/web.json');
    expect(repoFilesOf('packages/My App/').settings).toBe('apps/my-app.json');
    expect(repoFilesOf('services/.api').settings).toBe('apps/api.json');
  });

  it('draws when each step starts and marks the ones with problems', () => {
    const draft = draftOf({
      name: 'A',
      description: '',
      phases: [
        { id: 'plan', name: 'Plan', requirements: [] },
        { id: 'docs', name: 'Write docs', instructions: 'Plain words.', requirements: ['review'] },
      ],
    });
    const steps = stepsOf(draft.phases, [{ path: ['phases', 1, 'name'], message: 'x' }]);
    expect(steps.map((s) => [s.when, s.requirements, s.tag, s.invalid])).toEqual([
      ['When the space starts', [], undefined, undefined],
      ['After Plan', ['Code review'], 'Your instructions', true],
    ]);
  });
});
