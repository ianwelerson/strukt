import { Button, Dialog, Pill, WorkflowSteps, type Tone } from '@strukt/ui-kit';
import type { ReactNode } from 'react';
import { NO_STEPS, stepsOf, type WorkflowRow } from '@strukt/ui-kit/workflows';
import { workflowStyles as s } from '@strukt/ui-kit/workflows';

/**
 * The workflow in use: its name, where it comes from, its steps, and what you can do. It sits
 * inside the Workflow panel, so it has no frame of its own.
 */
export function WorkflowCard({
  workflow,
  badge,
  actions,
}: {
  workflow: WorkflowRow;
  badge: { text: string; tone: Tone };
  actions: ReactNode;
}) {
  return (
    <div className={s.current} role="group" aria-label={`Workflow: ${workflow.name}`}>
      <div className={s.currentHead}>
        <span className={s.currentName}>{workflow.name}</span>
        <Pill tone={badge.tone}>{badge.text}</Pill>
      </div>
      {workflow.description ? <p className={s.currentDesc}>{workflow.description}</p> : null}
      <WorkflowSteps
        label={`Steps of ${workflow.name}`}
        steps={stepsOf(workflow.phases)}
        empty={workflow.description ? undefined : NO_STEPS}
      />
      <div className={s.actions}>{actions}</div>
    </div>
  );
}

/** A confirm before a workflow change that can't be undone. */
export function ConfirmDialog({
  open,
  title,
  description,
  confirm,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirm: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={title}
      description={description}
      footer={
        <>
          <span className={s.grow} />
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            onClick={() => {
              onClose();
              onConfirm();
            }}
          >
            {confirm}
          </Button>
        </>
      }
    />
  );
}
