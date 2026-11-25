import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  Button,
  CheckChips,
  CommentRow,
  FindingRow,
  RequirementList,
  RequirementPills,
  NextBox,
  PhaseProgress,
  EvidenceGallery,
  WorkflowSteps,
} from '../src';

const meta: Meta = { title: 'Workflow' };
export default meta;

const PHASES = ['Plan', 'Implement', 'Review', 'Draft PR', 'Verify', 'Wrap up'];

export const Phases: StoryObj = {
  render: () => (
    <div style={{ width: 400, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PhaseProgress
        phases={PHASES.map((name, i) => ({ name, status: i < 1 ? 'done' : i === 1 ? 'current' : 'todo' }))}
      />
      <PhaseProgress
        variant="stepper"
        phases={PHASES.map((name, i) => ({ name, status: i < 3 ? 'done' : i === 3 ? 'hold' : 'todo' }))}
      />
    </div>
  ),
};

export const Steps: StoryObj = {
  render: () => (
    <div style={{ width: 420, display: 'flex', flexDirection: 'column', gap: 24 }}>
      <WorkflowSteps
        label="Ship as draft PR"
        steps={[
          { id: 'plan', name: 'Plan', when: 'When the space starts', what: 'The AI writes a short plan.' },
          {
            id: 'implement',
            name: 'Implement',
            when: 'After Plan',
            what: 'The AI makes the change with tests.',
            tag: 'Your instructions',
          },
          { id: 'review', name: 'Review', when: 'After Implement', requirements: ['Code review'] },
          { id: 'bad', name: '', when: 'After Review', invalid: true },
        ]}
      />
      <WorkflowSteps steps={[]} empty="No steps. Pushes still wait for local checks." />
    </div>
  ),
};

export const ReviewAndPr: StoryObj = {
  render: () => (
    <div style={{ width: 272, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <NextBox actions={<Button size="sm">Squash into one</Button>}>
        2 commits. Squash them into one, or approve keeping them.
      </NextBox>
      <RequirementList
        rows={[
          { id: 'a', tone: 'ok', label: 'Local checks', reason: 'Passed on 4f2a9c1.' },
          { id: 'b', tone: 'wait', label: 'One commit' },
          { id: 'c', tone: 'no', label: 'Explanation' },
        ]}
      />
      <FindingRow
        id="F1"
        title="Rounding on odd prices"
        location="price.ts:12"
        severity="med"
        detail="Round to cents."
      />
      <CheckChips
        checks={[
          { name: 'build', state: 'passing' },
          { name: 'tests', state: 'failing' },
          { name: 'e2e', state: 'pending' },
        ]}
      />
      <RequirementPills requirements={['Code review', 'Local CI', 'One commit']} />
      <EvidenceGallery
        sizes={[
          {
            size: '375×812',
            cells: [
              { label: 'Before' },
              { label: 'Design' },
              { label: 'After', note: 'Within 0.1%', tone: 'ok' },
            ],
          },
        ]}
      />
      <CommentRow author="lena-m" where="filters.ts:31">
        Can we debounce this?
      </CommentRow>
    </div>
  ),
};
