import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  checkWorkflow,
  issuesAt,
  phaseKindOf,
  workflowIssueText,
  workflowYaml,
  type WorkflowDraft,
} from './workflowSchema';

const draft = (over: Partial<WorkflowDraft> = {}): WorkflowDraft => ({
  name: 'Ship',
  description: '',
  phases: [
    { name: 'Plan', instructions: '', requirements: [] },
    { name: 'Review', instructions: 'Look at the tests first.\nThen the rest.', requirements: ['review'] },
  ],
  ...over,
});

describe('workflow schema', () => {
  it('accepts a good workflow and writes it as YAML that reads back the same', () => {
    const d = draft();
    const yaml = workflowYaml(d);
    expect(parse(yaml)).toEqual({
      name: 'Ship',
      phases: [
        { name: 'Plan' },
        {
          name: 'Review',
          instructions: 'Look at the tests first.\nThen the rest.',
          requirements: ['review'],
        },
      ],
    });
    expect(checkWorkflow(parse(yaml)).ok).toBe(true);
  });

  it('lists every problem with the field it belongs to', () => {
    const d = draft({
      name: ' ',
      phases: [
        { name: '', instructions: '', requirements: [] },
        { name: 'Review', instructions: '', requirements: ['review', 'lint'] },
      ],
    });
    const r = checkWorkflow(d);
    expect(r.ok).toBe(false);
    expect(issuesAt(r.issues, 'name').map((i) => i.message)).toEqual(['Give the workflow a name.']);
    expect(issuesAt(r.issues, 'phases', 0, 'name').map((i) => i.message)).toEqual(['Give this step a name.']);
    const requirement = issuesAt(r.issues, 'phases', 1, 'requirements')[0]!;
    expect(requirement.message).toMatch(/doesn't know the requirement lint/);
    expect(workflowIssueText(requirement, d)).toMatch(/^Step 2 \(Review\): /);
  });

  it('limits the steps and the field sizes', () => {
    const many = draft({
      phases: Array.from({ length: 13 }, (_, i) => ({ name: `S${i}`, instructions: '', requirements: [] })),
    });
    expect(issuesAt(checkWorkflow(many).issues, 'phases')[0]!.message).toMatch(/at most 12 steps/);
    const long = draft({ phases: [{ name: 'x'.repeat(41), instructions: '', requirements: [] }] });
    expect(issuesAt(checkWorkflow(long).issues, 'phases', 0, 'name')[0]!.message).toMatch(/under 40/);
  });

  it('names unknown fields in a file', () => {
    expect(checkWorkflow({ name: 'A', steps: [] }).issues[0]!.message).toMatch(/doesn't know steps/);
  });

  it('gives a step its built-in work by name', () => {
    expect(phaseKindOf('Open PR')).toBe('open_pr');
    expect(phaseKindOf(' wrap up ')).toBe('wrap_up');
    // Older files' names still work.
    expect(phaseKindOf('Draft PR')).toBe('open_pr');
    expect(phaseKindOf('hand-off')).toBe('wrap_up');
    expect(phaseKindOf('Write docs')).toBe('custom');
  });
});
