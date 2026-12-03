// Workflows and phases: where a space's phases are defined. A project's workflows (the built-in
// ones and the project's own in `.strukt/workflows/`), which one its new workspaces follow, and
// Strukt's own workflow screens (its steps picture and its editor) to make and change them.
import { useEffect, useState } from 'react';
import { Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button, Panel, PanelRow, Pill, RowText, Tooltip } from '@strukt/ui-kit';
import {
  REQUIREMENT_HINT,
  REQUIREMENT_LABEL,
  PHASE_SUMMARY,
  phaseKindOf,
  type RequirementId,
} from '@strukt/shared/browser';
import { line } from '../ui/parts';
import { NO_STEPS, WorkflowEditor, draftOf } from '@strukt/ui-kit/workflows';
import { orca } from '../ui/kit';
import type { WorkflowDetail } from '../protocol';

type Editing =
  { kind: 'new' } | { kind: 'customize'; base: WorkflowDetail } | { kind: 'edit'; workflow: WorkflowDetail };
type Data = {
  projects: { id: string; name: string }[];
  projectId: string | null;
  workflows: WorkflowDetail[];
  projectDefault: string | null;
};

const NONE = 'none';

/** "Fast mode skips Plan and Review": the phases Fast skips, by this workflow's own names. */
function fastSkips(phases: WorkflowDetail['phases']): string | null {
  const names = phases.filter((p) => p.kind === 'scope' || p.kind === 'inspect').map((p) => p.name);
  if (!names.length) return null;
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `Fast mode skips ${list}`;
}

export function Workflows() {
  const [data, setData] = useState<Data | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  const load = async (id: string | null = data?.projectId ?? null) =>
    setData(await orca.plugin.request('wf.list', { projectId: id }));
  useEffect(() => {
    void load(null);
  }, []);
  // Opening or closing the editor starts at the top of the page.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [editing]);

  if (!data) return <p className="sk-note">Loading the workflows</p>;
  if (!data.projectId) return <p className="sk-note">Add a project to Orca to set up its workflows.</p>;
  const project = data.projects.find((p) => p.id === data.projectId)!;
  const pid = data.projectId;
  // The workflow shown: the one you picked, else the one new workspaces follow, else the first.
  const current =
    data.workflows.find((w) => w.id === picked) ??
    data.workflows.find((w) => w.id === data.projectDefault) ??
    data.workflows[0];
  const useFor = (id: string | null) =>
    void orca.plugin
      .request('space.setProjectWorkflow', { projectId: pid, workflowId: id })
      .then(() => load());

  /** The picked workflow at full width: its phases as columns, in order, side by side. */
  const detail = (w: WorkflowDetail, isDefault: boolean, isRemoving: boolean) => (
    <Panel
      title={w.name}
      count={w.phases.length ? `${w.phases.length} phases` : 'No phases'}
      right={
        isRemoving ? (
          <span className="sk-actions">
            <span className="sk-note">{`Delete ${w.file}?`}</span>
            <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>
              Keep
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() =>
                void orca.plugin
                  .request('wf.remove', { projectId: pid, id: w.id })
                  .then(() => {
                    setRemoving(null);
                    setPicked(null);
                    return load();
                  })
                  .catch((e: Error) => setNote(e.message))
              }
            >
              Delete
            </Button>
          </span>
        ) : (
          <span className="sk-actions">
            {!isDefault ? (
              <Button size="sm" variant="ghost" onClick={() => useFor(w.id)}>
                Use for new workspaces
              </Button>
            ) : (
              <Pill tone="blue" dot>
                New workspaces follow it
              </Pill>
            )}
            {w.builtIn ? (
              <Button
                size="sm"
                variant="primary"
                icon={<Copy size={13} />}
                onClick={() => setEditing({ kind: 'customize', base: w })}
              >
                Customize a copy
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Copy size={13} />}
                  onClick={() => setEditing({ kind: 'customize', base: w })}
                >
                  Duplicate
                </Button>
                <Tooltip content="Delete this workflow">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 size={13} />}
                    aria-label="Delete this workflow"
                    onClick={() => setRemoving(w.id)}
                  />
                </Tooltip>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Pencil size={13} />}
                  onClick={() => setEditing({ kind: 'edit', workflow: w })}
                >
                  Edit phases
                </Button>
              </>
            )}
          </span>
        )
      }
      foot={
        <span className="sk-note">
          {line(
            w.builtIn ? 'Comes with Strukt' : `Kept in ${w.file}`,
            w.usedBy.length ? `followed by ${w.usedBy.join(', ')}` : 'no workspace follows it now',
            fastSkips(w.phases),
          )}
        </span>
      }
    >
      {w.description ? <p className="sk-lead">{w.description}</p> : null}
      {w.phases.length ? (
        <ol
          className="sk-phase-cols"
          style={{ ['--n' as string]: w.phases.length }}
          aria-label={`Phases of ${w.name}`}
        >
          {w.phases.map((p, i) => {
            const kind = phaseKindOf(p.name);
            return (
              <li key={p.id} className="sk-phase-col">
                <div className="sk-phase-top">
                  <span className="sk-phase-n">{i + 1}</span>
                  <b>{p.name}</b>
                </div>
                <div className="sk-phase-when">
                  {i === 0 ? 'When the workspace starts' : `After ${w.phases[i - 1]!.name}`}
                </div>
                <p className="sk-phase-what">{PHASE_SUMMARY[kind]}</p>
                <div className="sk-phase-tags">
                  {kind === 'custom' ? <Pill tone="purple">Your own step</Pill> : null}
                  {p.instructions ? (
                    <Tooltip
                      content={
                        p.instructions.length > 300 ? `${p.instructions.slice(0, 300)}…` : p.instructions
                      }
                    >
                      <span tabIndex={0}>
                        <Pill tone="cyan">Your instructions</Pill>
                      </span>
                    </Tooltip>
                  ) : null}
                  {kind === 'scope' || kind === 'inspect' ? <Pill tone="muted">Skipped in Fast</Pill> : null}
                </div>
                <div className="sk-phase-requirements">
                  <span className="sk-phase-label">Must pass</span>
                  {p.requirements.length ? (
                    <div className="sk-pills">
                      {p.requirements.map((g) => (
                        <Tooltip key={g} content={REQUIREMENT_HINT[g as RequirementId] ?? g}>
                          <span tabIndex={0}>
                            <Pill tone="green" dot>
                              {REQUIREMENT_LABEL[g as RequirementId] ?? g}
                            </Pill>
                          </span>
                        </Tooltip>
                      ))}
                    </div>
                  ) : (
                    <span className="sk-note">Nothing</span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="sk-note">{NO_STEPS}</p>
      )}
    </Panel>
  );

  if (editing) {
    const base =
      editing.kind === 'edit' ? editing.workflow : editing.kind === 'customize' ? editing.base : null;
    const initial = base
      ? draftOf({
          ...base,
          name: editing.kind === 'customize' ? `${base.name} for ${project.name}` : base.name,
        })
      : {
          name: '',
          description: '',
          phases: [
            { name: 'Scope', instructions: '', requirements: [] },
            { name: 'Build', instructions: '', requirements: [] },
          ],
        };
    return (
      <Panel className="sk-editor" bodyClassName="sk-editor-body">
        <WorkflowEditor
          initial={initial}
          title={
            editing.kind === 'edit'
              ? `Edit ${editing.workflow.name}`
              : editing.kind === 'customize'
                ? `Customize ${editing.base.name}`
                : 'New workflow'
          }
          intro={`Saved in ${project.name}’s repo, so you commit it and the team gets it.`}
          fileName={
            editing.kind === 'edit' && editing.workflow.file
              ? editing.workflow.file
              : '.strukt/workflows/<from the name>.yaml'
          }
          saveLabel="Save to the repo"
          startsWhen="When the workspace starts"
          onSave={async (yaml) => {
            const r = await orca.plugin.request('wf.save', {
              projectId: pid,
              id: editing.kind === 'edit' ? editing.workflow.id : null,
              yaml,
            });
            setNote(`Saved. Commit .strukt/workflows/${r.id}.yaml to share it.`);
            setEditing(null);
            await load();
          }}
          onCancel={() => setEditing(null)}
        />
      </Panel>
    );
  }

  return (
    <div className="sk-stack">
      <div className="sk-cols stretch">
        <Panel
          title="Workflows define the phases"
          right={
            <Button
              size="sm"
              variant="primary"
              icon={<Plus size={14} />}
              onClick={() => setEditing({ kind: 'new' })}
            >
              New workflow
            </Button>
          }
        >
          <p className="sk-lead">
            A workflow is the list of phases a workspace goes through, like plan, implement and review. Each
            phase can add your instructions for the agent and requirements that must pass before the next one.
            Strukt moves the workspace on when a phase is done.
          </p>
          <div className="sk-wf-controls">
            <label className="sk-label">
              Project
              <select className="sk-select" value={pid} onChange={(e) => void load(e.target.value)}>
                {data.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="sk-label">
              New workspaces follow
              <select
                className="sk-select"
                value={data.projectDefault ?? NONE}
                onChange={(e) => useFor(e.target.value === NONE ? null : e.target.value)}
              >
                <option value={NONE}>No workflow, not followed</option>
                {data.workflows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </Panel>
        <div className="sk-side">
          <Panel title="Where it’s kept">
            <div className="sk-facts flush">
              <div>
                <span>Built-in</span>
                <b>Free-form and Ship as draft PR come with Strukt</b>
              </div>
              <div>
                <span>Your own</span>
                <b className="mono">.strukt/workflows/</b>
              </div>
              <div>
                <span>New workspaces follow</span>
                <b className="mono">.strukt/project.json</b>
              </div>
              <div>
                <span>On or off</span>
                <b>Settings, Plugins, Strukt</b>
              </div>
            </div>
          </Panel>
        </div>
      </div>

      {note ? <p className="sk-note">{note}</p> : null}

      <div className="sk-wf-layout">
        <Panel title="Workflows" count={data.workflows.length} rows>
          {data.workflows.map((w) => (
            <PanelRow
              key={w.id}
              className={`sk-click sk-wf-item ${w.id === current?.id ? 'is-on' : ''}`}
              role="button"
              tabIndex={0}
              aria-pressed={w.id === current?.id}
              onClick={() => setPicked(w.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setPicked(w.id)}
            >
              <div className="sk-grow">
                <RowText
                  title={w.name}
                  meta={line(
                    w.phases.length ? `${w.phases.length} phases` : 'No phases',
                    w.builtIn ? 'built-in' : 'in the repo',
                  )}
                />
                {data.projectDefault === w.id || w.usedBy.length ? (
                  <div className="sk-pills">
                    {data.projectDefault === w.id ? (
                      <Pill tone="blue" dot>
                        New workspaces
                      </Pill>
                    ) : null}
                    {w.usedBy.length ? (
                      <Pill tone="green">{`${w.usedBy.length} workspace${w.usedBy.length === 1 ? '' : 's'}`}</Pill>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </PanelRow>
          ))}
        </Panel>
        {current ? detail(current, data.projectDefault === current.id, removing === current.id) : null}
      </div>
    </div>
  );
}
