import type { Meta, StoryObj } from '@storybook/react-vite';
import { Code2, GitPullRequest, Play, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Button, Chip, Count, IconButton, Kbd, Label, Pill, NumberField, Segmented, Toggle } from '../src';

const meta: Meta = { title: 'Controls' };
export default meta;

export const Buttons: StoryObj = {
  render: () => (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
      <Button variant="primary" icon={<Play size={14} />}>
        Create space and start
      </Button>
      <Button>Set up and wait</Button>
      <Button variant="ghost">Add to Up next</Button>
      <Button variant="danger">Archive</Button>
      <Button size="sm" icon={<GitPullRequest size={13} />}>
        Open PR
      </Button>
      <Button loading>Creating</Button>
      <Button disabled>Disabled</Button>
      <IconButton label="New space" shortcut="⌃⌘N" icon={<Code2 size={16} />} />
      <IconButton label="AI mode" pressed icon={<Sparkles size={16} />} />
    </div>
  ),
};

export const Choice: StoryObj = {
  render: function Render() {
    const [mode, setMode] = useState<'editor' | 'ai'>('editor');
    const [awake, setAwake] = useState(true);
    const [slots, setSlots] = useState(4);
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, alignItems: 'flex-start' }}>
        <Segmented
          label="Main view"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'editor', label: 'Editor', icon: <Code2 size={13} /> },
            { value: 'ai', label: 'AI', icon: <Sparkles size={13} /> },
          ]}
        />
        <Toggle checked={awake} onChange={setAwake} label="Keep the Mac awake while work runs" />
        <Toggle checked={false} onChange={() => {}} label="Disabled" disabled />
        <NumberField label="Work slots" value={slots} min={1} max={16} onChange={setSlots} />
      </div>
    );
  },
};

export const Labels: StoryObj = {
  render: () => (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
      <Label>All projects</Label>
      <Pill tone="green" dot>
        Working
      </Pill>
      <Pill tone="yellow" dot>
        Needs you
      </Pill>
      <Pill tone="blue">In review</Pill>
      <Pill tone="purple">AI changes</Pill>
      <Pill tone="muted">Paused</Pill>
      <Count value={3} label="3 need you" />
      <Count value={12} soft />
      <Chip>web</Chip>
      <Chip pressed onClick={() => {}}>
        Linear
      </Chip>
      <Kbd>⌃⌘N</Kbd>
    </div>
  ),
};
