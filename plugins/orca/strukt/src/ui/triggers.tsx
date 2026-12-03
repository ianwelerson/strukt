// Briefs that add themselves to the queue: on a schedule, or when a tracker item is assigned to
// you. Each one only adds a brief; the queue starts it like any other.
import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import {
  Button,
  IconButton,
  Input,
  Panel,
  PanelRow,
  RowText,
  Textarea,
  Toggle,
  Tooltip,
} from '@strukt/ui-kit';
import { orca } from '@strukt/orca-shared/orca';
import type { TriggerView, TriggerWhen } from '../protocol';

type Pick = 'hour' | 'day' | 'week' | 'minutes' | 'cron' | 'assigned';
const PICKS: { value: Pick; label: string }[] = [
  { value: 'day', label: 'Every day' },
  { value: 'hour', label: 'Every hour' },
  { value: 'week', label: 'Every week' },
  { value: 'minutes', label: 'Every so many minutes' },
  { value: 'cron', label: 'On a cron line' },
  { value: 'assigned', label: 'When a tracker item is assigned to you' },
];

function whenOf(pick: Pick, minutes: string, cron: string, autoStart: boolean): TriggerWhen {
  if (pick === 'hour') return { kind: 'every', minutes: 60 };
  if (pick === 'day') return { kind: 'every', minutes: 1440 };
  if (pick === 'week') return { kind: 'every', minutes: 10080 };
  if (pick === 'minutes') return { kind: 'every', minutes: Math.round(Number(minutes)) };
  if (pick === 'cron') return { kind: 'cron', cron: cron.trim() };
  return { kind: 'assigned', autoStart };
}

const at = (t: number | null) =>
  t ? new Date(t).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : null;

export function TriggersPanel({ onChanged }: { onChanged: () => Promise<void> }) {
  const [list, setList] = useState<TriggerView[] | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [d, setD] = useState({
    title: '',
    projectId: '',
    body: '',
    pick: 'day' as Pick,
    minutes: '30',
    cron: '0 9 * * 1-5',
    autoStart: false,
  });

  const load = useCallback(async () => {
    const [l, ps, cur] = await Promise.all([
      orca.plugin.request('trigger.list'),
      orca.plugin.request('queue.projects'),
      orca.plugin.request('space.current').catch(() => ({ space: null })),
    ]);
    setList(l);
    setProjects(ps);
    // The workspace in focus picks the project, like New brief. Else the first one.
    const here = cur.space?.projectId;
    const pid = here && ps.some((p) => p.id === here) ? here : (ps[0]?.id ?? '');
    setD((x) => (x.projectId ? x : { ...x, projectId: pid }));
  }, []);
  useEffect(() => void load(), [load]);

  const save = async (t: Partial<TriggerView> & { when: TriggerWhen }, id?: string) => {
    try {
      const wf = await orca.plugin.request('space.workflows', { projectId: t.projectId ?? d.projectId });
      await orca.plugin.request('trigger.save', {
        ...(id ? { id } : {}),
        title: t.title ?? d.title,
        projectId: t.projectId ?? d.projectId,
        instructions: t.instructions ?? d.body,
        when: t.when,
        workflowId: t.workflowId ?? wf.projectDefault ?? wf.workflows[0]?.id ?? 'ship-draft-pr',
        agent: 'claude',
        on: t.on ?? true,
      });
      setError(null);
      await load();
      await onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };

  return (
    <Panel
      title="Adds itself"
      count={list?.length ?? 0}
      rows
      right={
        adding ? (
          <IconButton size="sm" label="Close" icon={<X size={14} />} onClick={() => setAdding(false)} />
        ) : (
          <Button size="sm" icon={<Plus size={14} />} onClick={() => setAdding(true)}>
            New
          </Button>
        )
      }
      foot={
        <span className="sk-note">
          A brief that joins the queue on its own. The queue starts it like one you added.
        </span>
      }
    >
      {adding ? (
        <div className="sk-form">
          <label className="sk-label">
            Title
            <Input
              value={d.title}
              placeholder="Update the dependencies"
              onChange={(e) => setD({ ...d, title: e.target.value })}
            />
          </label>
          <label className="sk-label">
            When
            <select
              className="sk-select"
              value={d.pick}
              onChange={(e) => setD({ ...d, pick: e.target.value as Pick })}
            >
              {PICKS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          {d.pick === 'minutes' ? (
            <label className="sk-label">
              Minutes
              <Input
                inputMode="numeric"
                value={d.minutes}
                onChange={(e) => setD({ ...d, minutes: e.target.value })}
              />
            </label>
          ) : null}
          {d.pick === 'cron' ? (
            <label className="sk-label">
              Cron line, in this Mac’s time
              <Input value={d.cron} onChange={(e) => setD({ ...d, cron: e.target.value })} />
            </label>
          ) : null}
          <label className="sk-label">
            Project
            <select
              className="sk-select"
              value={d.projectId}
              onChange={(e) => setD({ ...d, projectId: e.target.value })}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {d.pick === 'assigned' ? (
            <label className="sk-toggle-row">
              <Toggle
                aria-label="Start assigned items on their own"
                checked={d.autoStart}
                onChange={(autoStart: boolean) => setD({ ...d, autoStart })}
              />
              <span>
                Start them on their own
                <span className="sk-note">
                  {d.autoStart
                    ? 'Anyone who can write an issue in this tracker writes what the agent reads. Turn this on only when you trust them.'
                    : 'Off: Strukt tells you, and the item waits in Assigned to you until you add it.'}
                </span>
              </span>
            </label>
          ) : null}
          {d.pick === 'assigned' ? null : (
            <label className="sk-label">
              Instructions
              <Textarea rows={3} value={d.body} onChange={(e) => setD({ ...d, body: e.target.value })} />
            </label>
          )}
          {error ? <p className="sk-err">{error}</p> : null}
          <span className="sk-row-actions show">
            <Button
              size="sm"
              variant="primary"
              disabled={!d.projectId || (d.pick !== 'assigned' && !d.title.trim())}
              onClick={async () => {
                const when = whenOf(d.pick, d.minutes, d.cron, d.autoStart);
                const ok = await save({
                  when,
                  title: d.pick === 'assigned' ? 'Items assigned to you' : d.title,
                });
                if (ok) {
                  setAdding(false);
                  setD({ ...d, title: '', body: '' });
                }
              }}
            >
              Add
            </Button>
          </span>
        </div>
      ) : null}
      {list?.length ? (
        list.map((t) => (
          <PanelRow key={t.id}>
            <div className="sk-grow">
              <RowText
                title={t.title}
                meta={[
                  t.whenText,
                  t.projectName,
                  t.on && t.nextAt ? `next ${at(t.nextAt)}` : null,
                  t.lastAddedAt ? `last added ${at(t.lastAddedAt)}` : null,
                ]
                  .filter(Boolean)
                  .join(', ')}
              />
            </div>
            {removing === t.id ? (
              <span className="sk-row-actions show">
                <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>
                  Keep
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() =>
                    void orca.plugin
                      .request('trigger.remove', { id: t.id })
                      .then(() => setRemoving(null))
                      .then(load)
                      .then(onChanged)
                  }
                >
                  Remove
                </Button>
              </span>
            ) : (
              <span className="sk-queue-actions">
                <Toggle
                  aria-label={t.on ? `Turn off ${t.title}` : `Turn on ${t.title}`}
                  checked={t.on}
                  onChange={(on: boolean) => void save({ ...t, on }, t.id)}
                />
                <Tooltip content="Remove it. Briefs it added stay in the queue">
                  <IconButton
                    size="sm"
                    label={`Remove ${t.title}`}
                    icon={<Trash2 size={13} />}
                    onClick={() => setRemoving(t.id)}
                  />
                </Tooltip>
              </span>
            )}
          </PanelRow>
        ))
      ) : adding ? null : (
        <PanelRow>
          <span className="sk-note">None yet.</span>
        </PanelRow>
      )}
    </Panel>
  );
}
