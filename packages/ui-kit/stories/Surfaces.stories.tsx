import type { Meta, StoryObj } from '@storybook/react-vite';
import { Archive, GitBranch, Settings } from 'lucide-react';
import { useState } from 'react';
import { Button, Card, Dialog, Field, Input, Menu, PromptEditor, Skeleton, Tabs } from '../src';

const meta: Meta = { title: 'Surfaces' };
export default meta;

export const Forms: StoryObj = {
  render: () => (
    <Card style={{ padding: 20, maxWidth: 520, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Field label="Name" hint="Shown in the sidebar.">
        {({ id, describedBy }) => (
          <Input id={id} aria-describedby={describedBy} placeholder="What are you working on?" />
        )}
      </Field>
      <Field label="Branch" error="A branch with this name already exists.">
        {({ id, describedBy, invalid }) => (
          <Input
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            defaultValue="pricing-toggle"
          />
        )}
      </Field>
      <Field label="Instructions">
        {({ id }) => (
          <PromptEditor
            id={id}
            placeholder="Describe the change and how you'll know it's done."
            renderPreview={(text) => <p>{text}</p>}
          />
        )}
      </Field>
    </Card>
  ),
};

export const DialogOpen: StoryObj = {
  render: function Render() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <Button onClick={() => setOpen(true)}>New space</Button>
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title="New space"
          description="Starts now and opens right away. Spaces you start yourself never wait in the queue."
          footer={
            <>
              <Button onClick={() => setOpen(false)}>Cancel</Button>
              <Button variant="primary">Create and open</Button>
            </>
          }
        >
          <Field label="Name">{({ id }) => <Input id={id} placeholder="What are you working on?" />}</Field>
        </Dialog>
      </>
    );
  },
};

export const MenuAndTabs: StoryObj = {
  render: function Render() {
    const [tab, setTab] = useState<'overview' | 'files' | 'chat'>('overview');
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 520 }}>
        <Menu
          trigger={<Button>Space actions</Button>}
          items={[
            { label: 'Rename branch', icon: <GitBranch size={14} /> },
            { label: 'Project settings', icon: <Settings size={14} />, shortcut: '⌘,' },
            { label: 'Archive', icon: <Archive size={14} />, separatorBefore: true },
          ]}
        />
        <Tabs
          label="Review"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'overview', label: 'Overview', content: <p>Summary and findings.</p> },
            { value: 'files', label: 'Files', content: <p>Changed files.</p> },
            { value: 'chat', label: 'Chat', content: <p>Ask about the change.</p> },
          ]}
        />
      </div>
    );
  },
};

export const Loading: StoryObj = {
  render: () => (
    <Card style={{ padding: 16, maxWidth: 520 }}>
      <Skeleton lines={3} label="Loading skills" />
    </Card>
  ),
};
