/**
 * The workflow editor: the workflow's name, then its steps in order. Each step has a type (a
 * built-in step or your own), instructions for the AI and the requirements that must pass before the
 * next. Every change is checked with the engine's own rules, problems show next to their field,
 * and Save waits until there are none. The picture beside it shows the workflow as you edit it,
 * or the file it is saved as.
 */
import {
  REQUIREMENT_HINT,
  REQUIREMENT_IDS,
  REQUIREMENT_LABEL,
  PHASE_NAME,
  WORKFLOW_LIMITS,
  checkWorkflow,
  issuesAt,
  phaseKindOf,
  workflowFileOf,
  workflowYaml,
  type RequirementId,
  type PhaseKind,
  type WorkflowDraft,
  type WorkflowIssue,
} from '@strukt/shared/browser';
import {
  Button,
  Card,
  Chip,
  Dialog,
  IconButton,
  Input,
  Label,
  Menu,
  Segmented,
  Select,
  WorkflowSteps,
} from '../index';
import { ArrowDown, ArrowUp, Check, Plus, Trash2 } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PromptField } from '../host';
import { NO_STEPS, STEP_TYPES, SUGGESTED_REQUIREMENTS, stepsOf } from './model';
import s from './Workflows.module.css';

/** Below this width the form and the preview take turns. */
const NARROW = 760;

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));

/** The problems of one field, under it. */
function Problems({ issues, id }: { issues: WorkflowIssue[]; id?: string }) {
  if (!issues.length) return null;
  return (
    <span className={s.problem} id={id} role="alert">
      {issues.map((i) => i.message).join(' ')}
    </span>
  );
}

export interface WorkflowEditorProps {
  /** What the editor starts from: a copy of the workflow it changes or customizes. */
  initial: WorkflowDraft;
  /** "Customize for this project", "Edit Team flow". */
  title: string;
  /** Under the title: what saving does. */
  intro?: ReactNode;
  /** Where it is saved, shown over the file view (".strukt/workflows/wf_1.yaml"). */
  fileName: string;
  saveLabel?: string;
  /** Saves the YAML; throws with the engine's message when it refuses it. */
  onSave: (yaml: string) => Promise<void>;
  onCancel: () => void;
  /** When the first step starts, in the host's words. Default "When the space starts". */
  startsWhen?: string;
}

export function WorkflowEditor({
  initial,
  title,
  intro,
  fileName,
  saveLabel = 'Save workflow',
  onSave,
  onCancel,
  startsWhen,
}: WorkflowEditorProps) {
  const [draft, setDraft] = useState<WorkflowDraft>(initial);
  const [view, setView] = useState<'edit' | 'steps' | 'file'>('edit');
  /** Steps whose instructions field is open while still empty. */
  const [notes, setNotes] = useState<Set<number>>(new Set());
  // Side by side when there is room; one at a time (Edit, Preview, View as file) when not.
  const ref = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => {
      const w = e?.contentRect.width ?? 0;
      setNarrow(w > 0 && w < NARROW);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const shown = narrow ? view : view === 'edit' ? 'steps' : view;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const ids = useId();
  const check = useMemo(() => checkWorkflow(workflowFileOf(draft)), [draft]);
  const issues = check.issues;
  const yaml = useMemo(() => workflowYaml(draft), [draft]);
  const dirty = yaml !== workflowYaml(initial);

  const setPhase = (i: number, next: Partial<WorkflowDraft['phases'][number]>) =>
    setDraft((d) => ({ ...d, phases: d.phases.map((p, n) => (n === i ? { ...p, ...next } : p)) }));
  const move = (i: number, by: -1 | 1) =>
    setDraft((d) => {
      const phases = [...d.phases];
      const [p] = phases.splice(i, 1);
      phases.splice(i + by, 0, p!);
      return { ...d, phases };
    });
  const remove = (i: number) => setDraft((d) => ({ ...d, phases: d.phases.filter((_, n) => n !== i) }));
  const add = (kind: PhaseKind) =>
    setDraft((d) => ({
      ...d,
      phases: [
        ...d.phases,
        {
          name: kind === 'custom' ? 'New step' : PHASE_NAME[kind],
          instructions: '',
          requirements: [...SUGGESTED_REQUIREMENTS[kind]],
        },
      ],
    }));
  const setType = (i: number, kind: PhaseKind) => {
    const p = draft.phases[i]!;
    if (phaseKindOf(p.name) === kind) return;
    setPhase(i, {
      name: kind === 'custom' ? 'New step' : PHASE_NAME[kind],
      // A built-in step's usual requirements, unless you already picked some.
      requirements: p.requirements.length ? p.requirements : [...SUGGESTED_REQUIREMENTS[kind]],
    });
  };
  const toggleRequirement = (i: number, g: RequirementId) => {
    const requirements = draft.phases[i]!.requirements;
    setPhase(i, {
      requirements: requirements.includes(g)
        ? requirements.filter((x) => x !== g)
        : REQUIREMENT_IDS.filter((x) => x === g || requirements.includes(x)),
    });
  };

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await onSave(yaml);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const count = issues.length;
  const listIssues = issues.filter((i) => i.path.length === 1 && i.path[0] === 'phases');

  return (
    <section ref={ref} className={s.editor} aria-label={title}>
      <div className={s.editorHead}>
        <div>
          <h3 className={s.editorTitle}>{title}</h3>
          {intro ? <p className={s.editorIntro}>{intro}</p> : null}
        </div>
      </div>
      {narrow ? (
        <Segmented
          label="Edit, preview or view the file"
          value={view}
          onChange={setView}
          options={[
            { value: 'edit', label: 'Edit' },
            { value: 'steps', label: 'Preview' },
            { value: 'file', label: 'View as file' },
          ]}
        />
      ) : null}
      <div className={narrow ? s.editorOne : s.editorGrid}>
        {narrow && view !== 'edit' ? null : (
          <div className={s.form}>
            <div className={s.field}>
              <label htmlFor={`${ids}-name`}>Name</label>
              <Input
                id={`${ids}-name`}
                value={draft.name}
                maxLength={WORKFLOW_LIMITS.name}
                aria-invalid={issuesAt(issues, 'name').length > 0}
                aria-describedby={`${ids}-name-err`}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
              <Problems id={`${ids}-name-err`} issues={issuesAt(issues, 'name')} />
            </div>
            <div className={s.field}>
              <label htmlFor={`${ids}-desc`}>Description</label>
              <Input
                id={`${ids}-desc`}
                value={draft.description}
                placeholder="What this workflow is for"
                maxLength={WORKFLOW_LIMITS.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
              <Problems issues={issuesAt(issues, 'description')} />
            </div>

            <Label className={s.stepsLabel}>Steps</Label>
            {draft.phases.length ? null : <p className={s.muted}>{NO_STEPS}</p>}
            <ol className={s.stepList}>
              {draft.phases.map((p, i) => {
                const kind = phaseKindOf(p.name);
                const at = (...path: (string | number)[]) => issuesAt(issues, 'phases', i, ...path);
                const stepName = p.name.trim() || `step ${i + 1}`;
                return (
                  <li key={i}>
                    <Card className={at().length ? `${s.step} ${s.stepBad}` : s.step}>
                      <div className={s.stepHead}>
                        <span className={s.stepNum}>{i + 1}</span>
                        <Select
                          label={`Type of step ${i + 1}`}
                          value={kind}
                          onChange={(k) => setType(i, k as PhaseKind)}
                          options={STEP_TYPES}
                          width={200}
                        />
                        {kind === 'custom' ? (
                          <Input
                            className={s.stepName}
                            aria-label={`Name of step ${i + 1}`}
                            value={p.name}
                            maxLength={WORKFLOW_LIMITS.phaseName + 10}
                            aria-invalid={at('name').length > 0}
                            onChange={(e) => setPhase(i, { name: e.target.value })}
                          />
                        ) : (
                          <span className={s.grow} />
                        )}
                        <span className={s.stepTools}>
                          <IconButton
                            label={`Move ${stepName} up`}
                            icon={<ArrowUp size={14} />}
                            disabled={i === 0}
                            onClick={() => move(i, -1)}
                          />
                          <IconButton
                            label={`Move ${stepName} down`}
                            icon={<ArrowDown size={14} />}
                            disabled={i === draft.phases.length - 1}
                            onClick={() => move(i, 1)}
                          />
                          <IconButton
                            label={`Remove ${stepName}`}
                            icon={<Trash2 size={14} />}
                            onClick={() => remove(i)}
                          />
                        </span>
                      </div>
                      <Problems issues={at('name')} />
                      <div className={s.requirements} role="group" aria-label={`Requirements of ${stepName}`}>
                        <span className={s.requirementsLabel}>Must pass before the next step</span>
                        <span className={s.requirementChips}>
                          {REQUIREMENT_IDS.map((g) => (
                            <Chip
                              key={g}
                              pressed={p.requirements.includes(g)}
                              icon={
                                p.requirements.includes(g) ? (
                                  <Check size={12} aria-hidden="true" />
                                ) : undefined
                              }
                              title={REQUIREMENT_HINT[g]}
                              onClick={() => toggleRequirement(i, g)}
                            >
                              {REQUIREMENT_LABEL[g]}
                            </Chip>
                          ))}
                        </span>
                      </div>
                      <Problems issues={at('requirements')} />
                      {p.instructions || notes.has(i) ? (
                        <PromptField
                          autoFocus={notes.has(i) && !p.instructions}
                          aria-label={`Instructions for ${stepName}`}
                          className={s.instructions}
                          value={p.instructions}
                          placeholder={
                            kind === 'custom'
                              ? 'What the AI does in this step'
                              : 'Added to the built-in instructions. Leave empty to use them as they are.'
                          }
                          note={
                            kind === 'custom' ? 'Instructions. Markdown.' : 'Your instructions. Markdown.'
                          }
                          onChange={(e) => setPhase(i, { instructions: e.target.value })}
                        />
                      ) : (
                        <button
                          type="button"
                          className={s.lnk}
                          aria-label={`Add instructions for ${stepName}`}
                          onClick={() => setNotes((n) => new Set(n).add(i))}
                        >
                          {kind === 'custom' ? 'Add instructions' : 'Add your own instructions'}
                        </button>
                      )}
                      <Problems issues={at('instructions')} />
                    </Card>
                  </li>
                );
              })}
            </ol>
            <Problems issues={listIssues} />
            <div className={s.addRow}>
              <Menu
                trigger={
                  <Button
                    size="sm"
                    icon={<Plus size={14} />}
                    disabled={draft.phases.length >= WORKFLOW_LIMITS.phases}
                  >
                    Add step
                  </Button>
                }
                items={STEP_TYPES.map((t) => ({
                  label: t.label,
                  separatorBefore: t.value === 'custom',
                  onSelect: () => add(t.value),
                }))}
              />
            </div>
          </div>
        )}

        {narrow && view === 'edit' ? null : (
          <aside className={s.preview} aria-label="Preview">
            {narrow ? null : (
              <Segmented
                label="Show the steps or the file"
                value={shown}
                onChange={setView}
                options={[
                  { value: 'steps', label: 'Preview' },
                  { value: 'file', label: 'View as file' },
                ]}
              />
            )}
            {shown === 'steps' ? (
              <div className={s.previewBody}>
                <b className={s.previewName}>{draft.name.trim() || 'Untitled workflow'}</b>
                {draft.description.trim() ? <p className={s.muted}>{draft.description.trim()}</p> : null}
                <WorkflowSteps
                  label="Preview"
                  steps={stepsOf(draft.phases, issues, startsWhen)}
                  empty={NO_STEPS}
                />
              </div>
            ) : (
              <div className={s.previewBody}>
                {fileName.startsWith('.strukt') ? (
                  <code className={s.fileName}>{fileName}</code>
                ) : (
                  <span className={s.muted}>{fileName}</span>
                )}
                <pre className={s.file} aria-label="The workflow as a file">
                  {yaml}
                </pre>
                <p className={s.muted}>
                  Read only. {narrow ? 'Edit the steps in Edit.' : 'Edit the steps on the left.'}
                </p>
              </div>
            )}
          </aside>
        )}
      </div>

      <div className={s.editorFoot}>
        {error ? <span className={s.problem}>{error}</span> : null}
        {count ? (
          <span className={s.problem} role="status">
            {count === 1 ? 'Fix 1 problem to save.' : `Fix ${count} problems to save.`}
          </span>
        ) : null}
        <span className={s.grow} />
        <Button onClick={() => (dirty ? setLeaving(true) : onCancel())}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={count > 0 || busy} onClick={() => void save()}>
          {saveLabel}
        </Button>
      </div>

      <Dialog
        open={leaving}
        onOpenChange={(o) => (o ? undefined : setLeaving(false))}
        title="Discard your changes?"
        description="The workflow stays as it was saved."
        footer={
          <>
            <span className={s.grow} />
            <Button onClick={() => setLeaving(false)}>Keep editing</Button>
            <Button variant="danger" onClick={onCancel}>
              Discard changes
            </Button>
          </>
        }
      />
    </section>
  );
}
