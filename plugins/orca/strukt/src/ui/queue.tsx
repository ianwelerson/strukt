// the queue's planning pieces: what an item waits for (Strukt's dependencies, with when each one
// counts as done), its size (Small, Medium, Large), and the plan seen as steps.
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button, Dialog, IconButton, Pill, Tooltip, type Tone } from '@strukt/ui-kit';
import type { BoardView, DependencyWhen, DependsOn, QueueRow } from '../protocol';
import { guessSize, sizeName } from '@strukt/core/queue/estimate';
import { orca } from './kit';

export const WHEN: Record<DependencyWhen, { label: string; says: string }> = {
  ready_for_review: { label: 'Ready for review', says: 'its draft PR is open, or its workflow is done' },
  handed_off: { label: 'Done', says: 'its workflow is finished' },
  merged: { label: 'Merged', says: 'its branch is merged into its base, or its pull request is merged' },
};
const WHENS = Object.keys(WHEN) as DependencyWhen[];

/** What an item can wait for: the other queued items, then the workspaces Strukt follows. */
export function targetsOf(view: BoardView, self?: string): { ref: string; label: string; group: string }[] {
  return [
    ...view.queue
      .filter((q) => q.status !== 'started' && q.id !== self)
      .map((q) => ({ ref: q.id, label: q.title, group: `Queued, ${q.projectName}` })),
    ...view.spaces.map((s) => ({ ref: s.workspaceId, label: s.title, group: 'Workspaces' })),
  ];
}

/** One line per thing it waits for: which one, and when it counts as done. */
export function DependsEditor({
  value,
  onChange,
  targets,
}: {
  value: DependsOn[];
  onChange: (v: DependsOn[]) => void;
  targets: { ref: string; label: string; group: string }[];
}) {
  const free = targets.filter((t) => !value.some((v) => v.ref === t.ref));
  const groups = (list: typeof targets) => [...new Set(list.map((t) => t.group))];
  return (
    <div className="sk-deps">
      {value.map((d, i) => {
        const options = targets.filter((t) => t.ref === d.ref || !value.some((v) => v.ref === t.ref));
        const known = targets.some((t) => t.ref === d.ref);
        return (
          <div key={d.ref} className="sk-dep">
            <select
              className="sk-select"
              aria-label="Waits for"
              value={d.ref}
              onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, ref: e.target.value } : x)))}
            >
              {known ? null : <option value={d.ref}>Removed</option>}
              {groups(options).map((g) => (
                <optgroup key={g} label={g}>
                  {options
                    .filter((t) => t.group === g)
                    .map((t) => (
                      <option key={t.ref} value={t.ref}>
                        {t.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <select
              className="sk-select sk-dep-when"
              aria-label="Counts as done when"
              value={d.when}
              onChange={(e) =>
                onChange(
                  value.map((x, j) => (j === i ? { ...x, when: e.target.value as DependencyWhen } : x)),
                )
              }
            >
              {WHENS.map((w) => (
                <option key={w} value={w}>
                  {WHEN[w].label}
                </option>
              ))}
            </select>
            <IconButton
              size="sm"
              label="Don’t wait for this"
              icon={<X size={13} />}
              onClick={() => onChange(value.filter((_, j) => j !== i))}
            />
          </div>
        );
      })}
      {value.length ? (
        <p className="sk-note">
          {`Starts once ${value
            .map(
              (d) =>
                `${targets.find((t) => t.ref === d.ref)?.label ?? 'a removed item'} is ${WHEN[d.when].label.toLowerCase()}`,
            )
            .join(' and ')}. Work in the same project builds on its branch until that’s merged.`}
        </p>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        icon={<Plus size={13} />}
        disabled={!free.length}
        onClick={() => onChange([...value, { ref: free[0]!.ref, when: 'ready_for_review' }])}
      >
        {value.length ? 'Wait for another' : 'Wait for something first'}
      </Button>
      {!targets.length ? (
        <p className="sk-note">Nothing to wait for yet. Add another brief or follow a workspace.</p>
      ) : null}
    </div>
  );
}

/** Size choices: the guess from the brief, or one you pick. */
export function SizeSelect({
  value,
  guess,
  onChange,
  label = 'Size',
}: {
  value: number | null;
  guess: number;
  onChange: (v: number | null) => void;
  label?: string;
}) {
  return (
    <label className="sk-label">
      {label}
      <select
        className="sk-select"
        value={value ?? 'auto'}
        onChange={(e) => onChange(e.target.value === 'auto' ? null : Number(e.target.value))}
      >
        <option value="auto">{`Guessed: ${sizeName(guess)}`}</option>
        <option value="1">Small</option>
        <option value="3">Medium</option>
        <option value="5">Large, two slots</option>
      </select>
    </label>
  );
}

export function SizePill({ r }: { r: QueueRow }) {
  const name = sizeName(r.estimate);
  if (!name) return null;
  return (
    <Tooltip
      content={`${r.estimateWhy}${(r.estimate ?? 0) >= 5 ? ' Large takes two work slots.' : ''} Change it in the item’s settings.`}
    >
      <span tabIndex={0}>
        <Pill
          tone={(r.estimate ?? 0) >= 5 ? 'purple' : 'muted'}
        >{`${name}${r.estimateBy === 'auto' ? ', guessed' : ''}`}</Pill>
      </span>
    </Tooltip>
  );
}

const DEP_TONE = (state: QueueRow['dependsOn'][number]['state'], when: DependencyWhen): Tone => {
  const rank = { queued: 0, working: 1, ready_for_review: 2, handed_off: 3, merged: 4, closed: 4 } as const;
  const need = { ready_for_review: 2, handed_off: 3, merged: 4 }[when];
  return state === null ? 'muted' : rank[state] >= need ? 'green' : 'yellow';
};

/** What it waits for, one line each, with a dot that turns green once it's met. Truncates in narrow panels. */
export function WaitLines({ r }: { r: QueueRow }) {
  if (!r.dependsOn.length) return null;
  return (
    <>
      {r.dependsOn.map((d) => {
        const tone = DEP_TONE(d.state, d.when);
        const tip = `Starts once ${d.label} is ${WHEN[d.when].label.toLowerCase()}: ${WHEN[d.when].says}.${tone === 'green' ? ' That’s met.' : d.state === null ? ' It’s gone, so it no longer holds this.' : ''}`;
        return (
          <span key={d.ref} className={`sk-plan-wait ${tone}`} title={tip}>
            {`After ${d.label}, ${WHEN[d.when].label.toLowerCase()}`}
          </span>
        );
      })}
    </>
  );
}

/** An item's settings: its size and what it waits for. */
export function ItemSettings({
  r,
  view,
  open,
  onClose,
  onSaved,
}: {
  r: QueueRow;
  view: BoardView;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [deps, setDeps] = useState<DependsOn[]>(r.dependsOn.map(({ ref, when }) => ({ ref, when })));
  const [size, setSize] = useState<number | null>(r.estimateBy === 'you' ? r.estimate : null);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setError(null);
    try {
      await orca.plugin.request('queue.setDependsOn', { id: r.id, dependsOn: deps });
      await orca.plugin.request('queue.setEstimate', { id: r.id, estimate: size });
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      width={540}
      title={r.title}
      description="How big it is, and what it waits for before The queue starts it."
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="sk-form">
        <SizeSelect value={size} guess={guessSize(r.title, r.instructions).estimate} onChange={setSize} />
        <div className="sk-label">
          Starts after
          <DependsEditor value={deps} onChange={setDeps} targets={targetsOf(view, r.id)} />
        </div>
        {error ? <p className="sk-err">{error}</p> : null}
      </div>
    </Dialog>
  );
}

/** The plan as steps: what can start now, then what each later step waits for. */
export function PlanSteps({ view, onEdit }: { view: BoardView; onEdit: (r: QueueRow) => void }) {
  const queued = view.queue.filter((q) => q.status !== 'started');
  const steps = Math.max(0, ...queued.map((q) => q.stage)) + 1;
  if (!queued.length) return <p className="sk-note">Nothing queued.</p>;
  return (
    <ol className="sk-plan" style={{ ['--n' as string]: steps }}>
      {Array.from({ length: steps }, (_, n) => (
        <li key={n} className="sk-plan-step">
          <div className="sk-plan-head">
            <b>{`Step ${n + 1}`}</b>
            <span className="sk-note">{n === 0 ? 'Starts in order as slots free' : `After step ${n}`}</span>
          </div>
          {queued
            .filter((q) => q.stage === n)
            .map((q) => (
              <button
                key={q.id}
                className={`sk-plan-card${q.held ? ' sk-paused' : ''}`}
                onClick={() => onEdit(q)}
              >
                <b>{q.title}</b>
                <span className="sk-note">{q.projectName}</span>
                <span className="sk-pills">
                  <SizePill r={q} />
                  {q.held ? (
                    <Pill tone="yellow" dot>
                      Paused
                    </Pill>
                  ) : null}
                </span>
                <WaitLines r={q} />
              </button>
            ))}
        </li>
      ))}
    </ol>
  );
}
