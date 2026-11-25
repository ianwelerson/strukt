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
    { name: 'Plan', instructions: '', gates: [] },
    { name: 'Review', instructions: 'Look at the tests first.\nThen the rest.', gates: ['review'] },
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
        { name: 'Review', instructions: 'Look at the tests first.\nThen the rest.', gates: ['review'] },
      ],
    });
    expect(checkWorkflow(parse(yaml)).ok).toBe(true);
  });

  it('lists every problem with the field it belongs to', () => {
    const d = draft({
      name: ' ',
      phases: [
        { name: '', instructions: '', gates: [] },
        { name: 'Review', instructions: '', gates: ['review', 'lint'] },
      ],
    });
    const r = checkWorkflow(d);
    expect(r.ok).toBe(false);
    expect(issuesAt(r.issues, 'name').map((i) => i.message)).toEqual(['Give the workflow a name.']);
    expect(issuesAt(r.issues, 'phases', 0, 'name').map((i) => i.message)).toEqual(['Give this step a name.']);
    const gate = issuesAt(r.issues, 'phases', 1, 'gates')[0]!;
    expect(gate.message).toMatch(/doesn't know the gate lint/);
    expect(workflowIssueText(gate, d)).toMatch(/^Step 2 \(Review\): /);
  });

  it('limits the steps and the field sizes', () => {
    const many = draft({
      phases: Array.from({ length: 13 }, (_, i) => ({ name: `S${i}`, instructions: '', gates: [] })),
    });
    expect(issuesAt(checkWorkflow(many).issues, 'phases')[0]!.message).toMatch(/at most 12 steps/);
    const long = draft({ phases: [{ name: 'x'.repeat(41), instructions: '', gates: [] }] });
    expect(issuesAt(checkWorkflow(long).issues, 'phases', 0, 'name')[0]!.message).toMatch(/under 40/);
  });

  it('names unknown fields in a file', () => {
    expect(checkWorkflow({ name: 'A', steps: [] }).issues[0]!.message).toMatch(/doesn't know steps/);
  });

  it('gives a step its built-in work by name', () => {
    expect(phaseKindOf('Draft PR')).toBe('draft_pr');
    expect(phaseKindOf(' hand-off ')).toBe('handoff');
    expect(phaseKindOf('Write docs')).toBe('custom');
  });
});
