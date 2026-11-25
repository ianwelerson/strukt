import type { Meta, StoryObj } from '@storybook/react-vite';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Button, Wizard } from '../src';

const meta: Meta = { title: 'Wizard' };
export default meta;

const steps = [
  { id: 'repo', label: 'Repository' },
  { id: 'projects', label: 'Projects' },
  { id: 'review', label: 'Review' },
] as const;
type Step = (typeof steps)[number]['id'];

export const AddProject: StoryObj = {
  render: function Render() {
    const [step, setStep] = useState<Step>('projects');
    const [open, setOpen] = useState(true);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Add a project</Button>
        <Wizard
          open={open}
          onOpenChange={setOpen}
          title="Add a project"
          icon={<Plus size={16} />}
          steps={steps}
          step={step}
          onStep={setStep}
          note="Everything here is editable later in the project settings."
          footer={
            <>
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <span style={{ flex: 1 }} />
              <Button variant="primary" onClick={() => setStep('review')}>
                Continue
              </Button>
            </>
          }
        >
          <h3 style={{ margin: 0 }}>Projects in harbor</h3>
          <p style={{ margin: 0, color: 'var(--fg-lo)' }}>One per app, plus the whole repo.</p>
        </Wizard>
      </>
    );
  },
};
