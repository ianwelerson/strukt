/**
 * The app's workflow (Settings › Pull requests): the one every project follows unless it has its
 * own. A built-in workflow is customized as a copy, your own ones are edited in place, with the
 * same editor as a project's.
 */
import { Button, Label, Select } from '@strukt/ui-kit';
import { Pencil, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Row } from '../CatalogForm';
import v from '../../views/Views.module.css';
import { WORKFLOW_INTRO } from './ProjectWorkflow';
import { ConfirmDialog, WorkflowCard } from './WorkflowCard';
import { WorkflowEditor } from '@strukt/ui-kit/workflows';
import { FREE_FORM, draftOf, type WorkflowRow } from '@strukt/ui-kit/workflows';
import { AppKitHost } from '../../kitHost';
import { workflowStyles as s } from '@strukt/ui-kit/workflows';

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));

export function AppWorkflow(props: Parameters<typeof AppWorkflowInner>[0]) {
  return (
    <AppKitHost>
      <AppWorkflowInner {...props} />
    </AppKitHost>
  );
}

function AppWorkflowInner({
  value,
  onPick,
  children,
}: {
  /** The app's `workflow.default`. */
  value: string;
  onPick: (id: string) => Promise<unknown> | void;
  /** More rows of the group (the requirement switches). */
  children?: ReactNode;
}) {
  const [workflows, setWorkflows] = useState<WorkflowRow[] | null>(null);
  const [editing, setEditing] = useState<{ base: WorkflowRow; copy: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    void window.strukt
      ?.query<WorkflowRow[]>('workflows.list', {})
      .then(setWorkflows)
      .catch((e: unknown) => setError(errorText(e)));
  }, []);
  useEffect(load, [load]);
  if (!workflows) return <p className={v.desc}>{error ?? 'Loading…'}</p>;
  const current = workflows.find((w) => w.id === value) ?? workflows.find((w) => w.id === FREE_FORM)!;

  if (editing)
    return (
      <div className={v.fgroup}>
        <WorkflowEditor
          initial={draftOf(editing.base)}
          title={editing.copy ? `Customize ${editing.base.name}` : `Edit ${editing.base.name}`}
          intro={
            editing.copy
              ? `Starts as a copy of ${editing.base.name}. Saving makes it the app's workflow. Projects with their own keep theirs.`
              : 'Projects with their own workflow keep theirs.'
          }
          fileName="Saved in Strukt on this Mac"
          saveLabel={editing.copy ? "Save and make it the app's" : 'Save workflow'}
          onSave={async (yaml) => {
            const b = window.strukt!;
            if (editing.copy) {
              const saved = await b.write<{ id: string }>('workflows.save', { yaml });
              await onPick(saved.id);
            } else await b.write('workflows.save', { workflowId: editing.base.id, yaml });
            setEditing(null);
            load();
          }}
          onCancel={() => setEditing(null)}
        />
      </div>
    );

  return (
    <div className={v.fgroup}>
      <Label>Workflow</Label>
      <p className={s.intro}>{WORKFLOW_INTRO}</p>
      <WorkflowCard
        workflow={current}
        badge={current.builtIn ? { text: 'Built in', tone: 'blue' } : { text: 'Your own', tone: 'purple' }}
        actions={
          current.builtIn ? (
            <Button
              size="sm"
              variant="primary"
              icon={<Pencil size={14} />}
              onClick={() => setEditing({ base: current, copy: true })}
            >
              Customize
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                icon={<Pencil size={14} />}
                onClick={() => setEditing({ base: current, copy: false })}
              >
                Edit
              </Button>
              <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setAsking(true)}>
                Remove
              </Button>
            </>
          )
        }
      />
      {error ? <p className={s.problem}>{error}</p> : null}
      <Row label="Default workflow" hint="Projects, environments and spaces can pick another.">
        <Select
          label="Default workflow"
          value={current.id}
          onChange={(id) => void onPick(id)}
          options={workflows.map((w) => ({
            value: w.id,
            label: w.name,
            group: w.builtIn ? 'Built in' : 'Your own',
          }))}
        />
      </Row>
      {children}
      <ConfirmDialog
        open={asking}
        title={`Remove ${current.name}?`}
        description="The app goes back to Free-form. Spaces that follow it go back to their project's workflow."
        confirm="Remove"
        onClose={() => setAsking(false)}
        onConfirm={() =>
          void (async () => {
            setError(null);
            try {
              await onPick(FREE_FORM);
              await window.strukt!.write('workflows.remove', { workflowId: current.id });
            } catch (e) {
              setError(errorText(e));
            }
            load();
          })()
        }
      />
    </div>
  );
}
