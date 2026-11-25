import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  CheckChips,
  CommentRow,
  FindingRow,
  GateList,
  PhaseProgress,
  ProofGallery,
  WorkflowSteps,
} from '../src';

describe('workflow pieces', () => {
  it('shows the current phase and where it is, leaving skipped phases out', () => {
    render(
      <PhaseProgress
        variant="stepper"
        phases={[
          { name: 'Plan', status: 'done' },
          { name: 'Review', status: 'skipped' },
          { name: 'Draft PR', status: 'hold' },
          { name: 'Hand-off', status: 'todo' },
        ]}
      />,
    );
    const label = screen.getByRole('group', { name: 'Phase 2 of 3: Draft PR' });
    expect([...label.querySelectorAll('span > span')].map((s) => s.textContent)).toEqual([
      'Draft PR',
      '2 of 3',
    ]);
  });

  it('lists gates, checks and findings with their state in words', () => {
    render(
      <>
        <GateList label="Gates" rows={[{ id: 'g', tone: 'ok', label: 'Local checks', reason: 'Passed.' }]} />
        <CheckChips checks={[{ name: 'lint', state: 'failing' }]} />
        <FindingRow id="F1" title="Rounding" severity="high" location="a.ts:3" />
      </>,
    );
    expect(screen.getByRole('list', { name: 'Gates' }).textContent).toBe('✓Local checksPassed.');
    expect(screen.getByText('lint').textContent).toBe('lint failing');
    expect(screen.getByText('High')).toBeTruthy();
  });
});

describe('proofs', () => {
  it('shows Before, Design and After per size, naming what is missing', () => {
    render(
      <ProofGallery
        label="Proofs"
        sizes={[
          {
            size: '390×844',
            cells: [
              { label: 'Before', src: 'data:image/png;base64,AA==' },
              { label: 'Design' },
              { label: 'After', src: 'data:image/png;base64,AA==', note: '2.4% different', tone: 'bad' },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByRole('img', { name: 'Before at 390×844' })).toBeTruthy();
    expect(screen.getByLabelText('Design at 390×844: not taken')).toBeTruthy();
    expect(screen.getByText('2.4% different')).toBeTruthy();
  });

  it("a comment's file and line open it when the row can", () => {
    const open = vi.fn();
    const { rerender } = render(
      <CommentRow author="sam" where="src/price.ts:12" onOpen={open}>
        Use the shared helper.
      </CommentRow>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'src/price.ts:12' }));
    expect(open).toHaveBeenCalledOnce();
    rerender(
      <CommentRow author="sam" where="src/price.ts:12">
        Use the shared helper.
      </CommentRow>,
    );
    expect(screen.queryByRole('button', { name: 'src/price.ts:12' })).toBeNull();
    expect(screen.getByText('src/price.ts:12').tagName).toBe('CODE');
  });

  it('draws the steps of a workflow in order with when, what and their gates', () => {
    const { rerender } = render(
      <WorkflowSteps
        label="Steps"
        steps={[
          { id: '0', name: 'Plan', when: 'When the space starts', what: 'Writes a plan.' },
          { id: '1', name: 'Review', when: 'After Plan', gates: ['Code review'], tag: 'Your instructions' },
        ]}
      />,
    );
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.querySelector('b')?.textContent)).toEqual(['Plan', 'Review']);
    expect(items[1]!.textContent).toBe('2ReviewYour instructionsAfter PlanMust passCode review');
    rerender(<WorkflowSteps steps={[]} empty="No steps." />);
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.getByText('No steps.')).toBeTruthy();
  });
});
