/**
 * A project's Workflow tab: what a workflow is, the one this project's new spaces follow (the
 * app's, or this project's own), and the editor to customize it. A customized workflow starts as
 * a copy of the app's. When the project keeps its settings in the repo it is saved in `.strukt/`
 * to commit, otherwise in Strukt on this Mac.
 */
import { Button, CardActions, InboxCard, Label, Select } from '@strukt/ui-kit';
import { Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ConfigSpaceButton, ConfigSpaceNote, useConfigChanged } from '../../projects/ConfigSpace';
import { Row } from '../CatalogForm';
import v from '../../views/Views.module.css';
import { ConfirmDialog, WorkflowCard } from './WorkflowCard';
import { WorkflowEditor } from '@strukt/ui-kit/workflows';
import { FREE_FORM, draftOf, repoFilesOf, type WorkflowRow } from '@strukt/ui-kit/workflows';
import { takeRecreateAsk, type RemovedWorkflow } from './removed';
import { AppKitHost } from '../../kitHost';
import { workflowStyles as s } from '@strukt/ui-kit/workflows';

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));

export const WORKFLOW_INTRO =
  'A workflow is the list of steps a space goes through, like plan, implement and review. Strukt moves the space to the next step when the current one is done and its requirements pass. Each step can add your own instructions for the AI.';

type Editing =
  | { kind: 'customize'; base: WorkflowRow }
  | { kind: 'edit'; workflow: WorkflowRow }
  | { kind: 'new' }
  /** A new workflow from one a pull removed from the repo. */
  | { kind: 'recreate'; removed: RemovedWorkflow };

export interface ProjectWorkflowProps {
  project: { id: string; name: string; appPath: string };
  /** The project's `workflow.default` and where it comes from. */
  value: string;
  source: string | undefined;
  /** The project's value comes from the whole repo's settings (an app of a monorepo). */
  inherited?: boolean;
  onPick: (id: string) => Promise<unknown> | void;
  /** Follow the app's workflow again. */
  onClear: () => Promise<unknown> | void;
}

export function ProjectWorkflowTab(props: Parameters<typeof ProjectWorkflowTabInner>[0]) {
  return (
    <AppKitHost>
      <ProjectWorkflowTabInner {...props} />
    </AppKitHost>
  );
}

function ProjectWorkflowTabInner({
  project: p,
  value,
  source,
  inherited = false,
  onPick,
  onClear,
}: ProjectWorkflowProps) {
  const [workflows, setWorkflows] = useState<WorkflowRow[] | null>(null);
  const [appValue, setAppValue] = useState<string>(FREE_FORM);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [asking, setAsking] = useState<'reset' | WorkflowRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<RemovedWorkflow[]>([]);
  /** The project's choice of a removed workflow was cleared here: its settings file changed. */
  const [cleared, setCleared] = useState(false);
  // Home's Make a new workflow from it opens the editor here, once the card's workflow is read.
  const [asked] = useState(takeRecreateAsk);
  const load = useCallback(() => {
    const b = window.strukt;
    if (!b) return;
    void b
      .query<RemovedWorkflow[]>('workflows.removed', { projectId: p.id })
      .then((list) => {
        setRemoved(list);
        const hit = asked ? list.find((r) => r.cardId === asked) : undefined;
        if (hit) setEditing((e) => e ?? { kind: 'recreate', removed: hit });
      })
      .catch(() => {});
    void b
      .query<WorkflowRow[]>('workflows.list', { projectId: p.id })
      .then(setWorkflows)
      .catch((e: unknown) => setError(errorText(e)));
    void b
      .query<Record<string, unknown>>('settings.get', {})
      .then((app) => setAppValue(String(app['workflow.default'] ?? FREE_FORM)))
      .catch(() => {});
  }, [p.id, asked]);
  useEffect(load, [load]);
  // A workflow edited in the config space reads again.
  useConfigChanged(p.id, load);

  if (!workflows) return <p className={v.desc}>{error ?? 'Loading…'}</p>;
  const byId = (id: string) => workflows.find((w) => w.id === id);
  const free = byId(FREE_FORM)!;
  // A project's choice can name a workflow a pull removed: then it follows the app's.
  const own = source === 'project' && Boolean(byId(value));
  // It still names one that's gone. Clearing it is a change to the repo when the project saves there.
  const stale = source === 'project' && value !== '' && !byId(value);
  const canClear = stale && !inherited;
  const whereText = own
    ? 'Picked in this project.'
    : stale
      ? 'This project still names a removed workflow.'
      : 'Change it for every project in Settings › Pull requests.';
  const useApp = () =>
    void run(async () => {
      await onClear();
      setCleared(true);
    });
  const current = (own ? byId(value) : byId(appValue)) ?? free;
  const custom = own && current.projectId === p.id;
  /** Where the engine keeps a project workflow: its file in the repo, or Strukt on this Mac. */
  const savedAt = (w: WorkflowRow) => w.file ?? 'Saved in Strukt on this Mac';
  /** The files the config space takes for it, relative to `.strukt/`. */
  const repoPaths = (w: WorkflowRow) =>
    w.file ? [w.file.replace(/^\.strukt\//, ''), repoFilesOf(p.appPath).settings] : [];

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
    load();
  }

  async function save(yaml: string) {
    const b = window.strukt!;
    if (editing?.kind === 'recreate') {
      const made = await b.write<{ id: string }>('workflows.recreate', {
        cardId: editing.removed.cardId,
        yaml,
      });
      // It was the project's workflow: the new one takes its place.
      if (editing.removed.wasDefault) await onPick(made.id);
    } else if (editing?.kind === 'edit') {
      await b.write('workflows.save', { workflowId: editing.workflow.id, projectId: p.id, yaml });
    } else {
      const saved = await b.write<{ id: string }>('workflows.save', { projectId: p.id, yaml });
      // Customize makes the copy this project's workflow; a new one is only added to the list.
      if (editing?.kind === 'customize') await onPick(saved.id);
    }
    setEditing(null);
    load();
  }

  if (editing) {
    if (editing.kind === 'recreate') {
      const r = editing.removed;
      return (
        <div className={v.fgroup}>
          <WorkflowEditor
            initial={draftOf(r.workflow)}
            title={`New workflow from ${r.name}`}
            intro={`Starts as a copy of ${r.name}, which was removed from the repo. It's saved as a new workflow with this project's settings.`}
            fileName="Saved with this project's settings"
            saveLabel={r.wasDefault ? 'Save and use for this project' : 'Save workflow'}
            onSave={save}
            onCancel={() => setEditing(null)}
          />
        </div>
      );
    }
    const initial =
      editing.kind === 'customize'
        ? draftOf(editing.base)
        : editing.kind === 'edit'
          ? draftOf(editing.workflow)
          : { name: 'New workflow', description: '', phases: [] };
    return (
      <div className={v.fgroup}>
        <WorkflowEditor
          initial={initial}
          title={
            editing.kind === 'customize'
              ? `Customize for ${p.name}`
              : editing.kind === 'edit'
                ? `Edit ${editing.workflow.name}`
                : 'New workflow'
          }
          intro={
            editing.kind === 'customize'
              ? `Starts as a copy of ${editing.base.name}. Saving makes it this project's workflow. The app's stays as it is.`
              : "Saved with this project's settings, in the repo's .strukt/ when the project keeps them there."
          }
          fileName={
            editing.kind === 'edit' ? savedAt(editing.workflow) : "Saved with this project's settings"
          }
          saveLabel={editing.kind === 'customize' ? 'Save and use for this project' : 'Save workflow'}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      </div>
    );
  }

  const others = workflows.filter((w) => w.projectId === p.id && w.id !== current.id);
  return (
    <>
      {removed.map((r) => (
        <InboxCard
          key={r.cardId}
          className={s.removed}
          label="Needs you"
          title={`${r.name} was removed from the repo`}
        >
          <p className={s.intro}>
            {r.wasDefault
              ? `A change in the repo deleted ${r.file || 'its file'}. New spaces now use the app's workflow. Spaces already on it keep it until they finish.`
              : `A change in the repo deleted ${r.file || 'its file'}. Spaces already on it keep it until they finish.`}
            {canClear && value === r.workflowId ? " This project's settings still name it." : ''}
          </p>
          <CardActions>
            <Button
              size="sm"
              variant="primary"
              icon={<Plus size={14} />}
              onClick={() => setEditing({ kind: 'recreate', removed: r })}
            >
              Make a new workflow from it
            </Button>
            {canClear && value === r.workflowId ? (
              <Button size="sm" variant="ghost" onClick={useApp}>
                Use the app&apos;s
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void run(() => window.strukt!.write('inbox.dismiss', { cardId: r.cardId }))}
            >
              Dismiss
            </Button>
          </CardActions>
        </InboxCard>
      ))}
      <div className={v.fgroup}>
        <Label>Workflow</Label>
        <p className={s.intro}>{WORKFLOW_INTRO}</p>
        <WorkflowCard
          workflow={current}
          badge={
            custom
              ? { text: 'Custom for this project', tone: 'purple' }
              : own
                ? { text: 'Picked for this project', tone: 'purple' }
                : { text: "The app's workflow", tone: 'blue' }
          }
          actions={
            custom ? (
              <>
                <Button
                  size="sm"
                  icon={<Pencil size={14} />}
                  onClick={() => setEditing({ kind: 'edit', workflow: current })}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<RotateCcw size={14} />}
                  onClick={() => setAsking('reset')}
                >
                  Reset to the app&apos;s
                </Button>
                {current.file ? (
                  <ConfigSpaceButton projectId={p.id} paths={repoPaths(current)} size="sm" variant="ghost" />
                ) : null}
                <span className={s.where} title={savedAt(current)}>
                  {savedAt(current)}
                </span>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Pencil size={14} />}
                  onClick={() => setEditing({ kind: 'customize', base: current })}
                >
                  Customize for this project
                </Button>
                {own || canClear ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={own ? () => void run(async () => onClear()) : useApp}
                  >
                    Use the app&apos;s
                  </Button>
                ) : null}
                <span className={s.where} title={whereText}>
                  {whereText}
                </span>
              </>
            )
          }
        />
        {cleared ? (
          <ConfigSpaceNote projectId={p.id} paths={[repoFilesOf(p.appPath).settings]} className={s.saved} />
        ) : null}
        {error ? <p className={s.problem}>{error}</p> : null}
      </div>

      <div className={v.fgroup}>
        <Label>Other workflows</Label>
        <Row label="Workflow for new spaces" hint="Environments and spaces can pick another.">
          <Select
            label="Workflow for new spaces"
            value={current.id}
            onChange={(id) => void run(async () => onPick(id))}
            options={workflows.map((w) => ({
              value: w.id,
              label: w.name,
              group: w.builtIn ? 'Built in' : w.projectId ? 'This project' : 'The app',
            }))}
          />
        </Row>
        {others.length ? (
          <div className={s.others}>
            {others.map((w) => (
              <div key={w.id} className={s.other}>
                <span className={s.otherText}>
                  <b>{w.name}</b>
                  <small>{w.phases.length ? w.phases.map((x) => x.name).join(', ') : 'No steps'}</small>
                </span>
                <Button size="sm" variant="ghost" onClick={() => setEditing({ kind: 'edit', workflow: w })}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Trash2 size={14} />}
                  aria-label={`Remove ${w.name}`}
                  onClick={() => setAsking(w)}
                >
                  Remove
                </Button>
              </div>
            ))}
          </div>
        ) : null}
        <div className={s.actions} style={{ marginTop: 'var(--s-4)' }}>
          <Button size="sm" icon={<Plus size={14} />} onClick={() => setEditing({ kind: 'new' })}>
            New workflow
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={asking === 'reset'}
        title="Reset to the app's workflow?"
        description={`This project's workflow is removed${current.file ? `, with ${current.file}` : ''}. New spaces follow ${byId(appValue)?.name ?? 'the app’s workflow'} again.`}
        confirm="Reset"
        onClose={() => setAsking(null)}
        onConfirm={() =>
          void run(async () => {
            await onClear();
            await window.strukt!.write('workflows.remove', { workflowId: current.id, projectId: p.id });
          })
        }
      />
      <ConfirmDialog
        open={typeof asking === 'object' && asking !== null}
        title={`Remove ${typeof asking === 'object' && asking ? asking.name : ''}?`}
        description="Spaces and environments that follow it go back to this project's workflow."
        confirm="Remove"
        onClose={() => setAsking(null)}
        onConfirm={() => {
          const w = asking as WorkflowRow;
          void run(() => window.strukt!.write('workflows.remove', { workflowId: w.id, projectId: p.id }));
        }}
      />
    </>
  );
}
