/**
 * Work › Queued › Scheduled (D34.3, ADR 0067): briefs that add themselves to the queue on a
 * schedule or when something happens. Each shows when it adds itself next, why it last added
 * nothing, Run now and its switch. Add makes one. Nothing here starts work: the briefs wait
 * their turn in the queue like the ones you add.
 */
import {
  Button,
  Dialog,
  Input,
  Label,
  NumberField,
  Segmented,
  Select,
  Textarea,
  Toggle,
} from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { CalendarClock, Play, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import { useWorkspace } from '../data/workspace';
import { useWork } from './useWork';
import s from './Scheduled.module.css';
import w from './Work.module.css';

export const TRIGGER_EVENTS = [
  'pr_merged',
  'pr_closed',
  'pr_checks_failed',
  'review_requested',
  'tracker_item_assigned',
  'tracker_item_came_back',
] as const;
export type TriggerEvent = (typeof TRIGGER_EVENTS)[number];

export type TriggerWhen =
  | { kind: 'every'; minutes: number }
  | { kind: 'cron'; cron: string }
  | { kind: 'event'; event: TriggerEvent; anyProject?: boolean };

/** A scheduled or triggered brief, as triggers.list answers. */
export interface Trigger {
  id: string;
  title: string;
  projectId: string;
  instructions: string;
  when: TriggerWhen;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastSkipped: string | null;
}

export const EVENT_LABEL: Record<TriggerEvent, string> = {
  pr_merged: 'When a PR merges',
  pr_closed: 'When a PR closes without merging',
  pr_checks_failed: 'When a PR’s checks fail',
  review_requested: 'When a review is asked of you',
  tracker_item_assigned: 'When a ticket is assigned to you',
  tracker_item_came_back: 'When a ticket comes back',
};

const DAY_NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

/**
 * A cron line in words, for the common shapes: a fixed time every day, on weekdays, at weekends
 * or on listed days ("Weekdays at 09:00", "Mondays and Thursdays at 18:30"). Null for anything
 * else, which shows as the cron line itself.
 */
export function cronText(cron: string): string | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [min, hour, dom, month, dow] = parts as [string, string, string, string, string];
  if (!/^\d{1,2}$/.test(min) || !/^\d{1,2}$/.test(hour) || dom !== '*' || month !== '*') return null;
  if (Number(min) > 59 || Number(hour) > 23) return null;
  const at = `at ${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
  if (dow === '*') return `Every day ${at}`;
  if (dow === '1-5') return `Weekdays ${at}`;
  if (dow === '0,6' || dow === '6,0') return `Weekends ${at}`;
  const days: number[] = [];
  for (const piece of dow.split(',')) {
    const range = piece.match(/^(\d)(?:-(\d))?$/);
    if (!range) return null;
    const from = Number(range[1]);
    const to = range[2] === undefined ? from : Number(range[2]);
    if (from > 7 || to > 7 || to < from) return null;
    for (let d = from; d <= to; d++) days.push(d % 7);
  }
  const names = [...new Set(days)].sort((a, b) => a - b).map((d) => DAY_NAMES[d]!);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `${list} ${at}`;
}

/** "Every 30 min", "Every 2 h", "Weekdays at 09:00", "When a PR merges, any project". */
export function whenText(when: TriggerWhen): string {
  if (when.kind === 'every') {
    const m = when.minutes;
    if (m % 10_080 === 0) return m === 10_080 ? 'Every week' : `Every ${m / 10_080} weeks`;
    if (m % 1440 === 0) return m === 1440 ? 'Every day' : `Every ${m / 1440} days`;
    return m % 60 === 0 ? `Every ${m / 60} h` : `Every ${m} min`;
  }
  if (when.kind === 'cron') return cronText(when.cron) ?? `On ${when.cron}`;
  return `${EVENT_LABEL[when.event]}${when.anyProject ? ', any project' : ''}`;
}

const time = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "Next today 09:00", "Next tomorrow 09:00", "Next Tue 09:00", "Next Dec 3 09:00". */
export function nextText(at: number, now = Date.now()): string {
  const d = new Date(at);
  const day = (x: number) => new Date(x).setHours(0, 0, 0, 0);
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days <= 0) return `Next today ${time(d)}`;
  if (days === 1) return `Next tomorrow ${time(d)}`;
  if (days < 7) return `Next ${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time(d)}`;
  return `Next ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${time(d)}`;
}

const at = (h: number, m = 0, plusDays = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + plusDays);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};

/** Sample data: one schedule, one event trigger that skipped, one that is off. */
export const sampleTriggers = (): Trigger[] => [
  {
    id: 'trg_docs',
    title: 'Morning docs pass',
    projectId: 'strukt',
    instructions: '',
    when: { kind: 'cron', cron: '0 9 * * 1-5' },
    enabled: true,
    nextRunAt: at(9, 0, 1),
    lastRunAt: at(9),
    lastSkipped: null,
  },
  {
    id: 'trg_checks',
    title: 'Fix failing checks',
    projectId: 'web',
    instructions: '',
    when: { kind: 'event', event: 'pr_checks_failed' },
    enabled: true,
    nextRunAt: null,
    lastRunAt: null,
    lastSkipped: 'Its last brief still waits in the queue',
  },
  {
    id: 'trg_deps',
    title: 'Update dependencies',
    projectId: 'api',
    instructions: '',
    when: { kind: 'every', minutes: 10_080 },
    enabled: false,
    nextRunAt: null,
    lastRunAt: null,
    lastSkipped: null,
  },
];

const live = () =>
  typeof window !== 'undefined' && Boolean(window.strukt) && useWorkspace.getState().source === 'engine';

interface TriggersState {
  list: Trigger[] | null;
  load(): Promise<void>;
}

export const useTriggers = create<TriggersState>()((set) => ({
  list: null,
  async load() {
    if (!live()) return set({ list: sampleTriggers() });
    try {
      set({ list: await window.strukt!.query<Trigger[]>('triggers.list', {}) });
    } catch {
      set({ list: [] });
    }
  },
}));

/** The Scheduled section under the queue's cards, only the project's when Work is filtered to one. */
export function Scheduled({ projectId = null }: { projectId?: string | null }) {
  const list = useTriggers((t) => t.list);
  const projectName = useWorkspace((x) => x.projects.find((p) => p.id === projectId)?.name);
  const load = useTriggers((t) => t.load);
  const source = useWorkspace((x) => x.source);
  const act = useWork((x) => x.act);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Trigger | null>(null);
  useEffect(() => {
    void load();
  }, [load, source]);
  const run = useCallback(
    async (
      path: 'triggers.runNow' | 'triggers.update' | 'triggers.remove',
      input: unknown,
      toast?: string,
    ) => {
      try {
        await act(path, input, toast);
      } catch {
        // act shows the error under the header.
      }
      await load();
    },
    [act, load],
  );
  const triggers = (list ?? []).filter((t) => !projectId || t.projectId === projectId);
  return (
    <section className={s.sched} aria-label="Scheduled">
      <div className={s.head}>
        <CalendarClock aria-hidden="true" />
        <b>Scheduled</b>
        <span className={w.count}>{triggers.length}</span>
        <Button size="sm" variant="ghost" icon={<Plus />} onClick={() => setAdding(true)}>
          Add
        </Button>
      </div>
      {triggers.length ? (
        <ul className={s.list}>
          {triggers.map((t) => (
            <TriggerRow
              key={t.id}
              trigger={t}
              onRun={() => void run('triggers.runNow', { triggerId: t.id }, `${t.title} added to the queue`)}
              onToggle={(on) => void run('triggers.update', { triggerId: t.id, enabled: on })}
              onRemove={() => setRemoving(t)}
            />
          ))}
        </ul>
      ) : (
        <p className={s.none}>
          {projectId && list?.length
            ? `Nothing scheduled for ${projectName ?? 'this project'}.`
            : 'Briefs that add themselves on a schedule or when a PR or ticket changes.'}
        </p>
      )}
      {adding ? (
        <AddTrigger
          projectId={projectId}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            void load();
          }}
        />
      ) : null}
      {removing ? (
        <Dialog
          open
          onOpenChange={(o) => (o ? undefined : setRemoving(null))}
          title={`Remove ${removing.title}?`}
          description="It stops adding itself to the queue. Briefs it already added stay."
          footer={
            <>
              <Button onClick={() => setRemoving(null)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={() => {
                  const t = removing;
                  setRemoving(null);
                  void run('triggers.remove', { triggerId: t.id }, `${t.title} removed`);
                }}
              >
                Remove
              </Button>
            </>
          }
        />
      ) : null}
    </section>
  );
}

function TriggerRow({
  trigger: t,
  onRun,
  onToggle,
  onRemove,
}: {
  trigger: Trigger;
  onRun: () => void;
  onToggle: (on: boolean) => void;
  onRemove: () => void;
}) {
  const project = useWorkspace((x) => x.projects.find((p) => p.id === t.projectId));
  const next = !t.enabled ? 'Off' : t.nextRunAt ? nextText(t.nextRunAt) : null;
  return (
    <li className={clsx(s.row, !t.enabled && s.off)}>
      <div className={s.top}>
        <b className={s.title} title={t.title}>
          {t.title}
        </b>
        <Toggle checked={t.enabled} onChange={onToggle} aria-label={`${t.title} on`} />
      </div>
      <div className={s.meta}>
        <span title={t.when.kind === 'cron' ? `Cron: ${t.when.cron}` : undefined}>{whenText(t.when)}</span>
        {project ? <span>{project.name}</span> : null}
        {next ? <span>{next}</span> : null}
      </div>
      {t.lastSkipped ? <div className={s.skip}>Skipped: {t.lastSkipped}</div> : null}
      <div className={s.acts}>
        <Button size="sm" variant="ghost" icon={<Play />} onClick={onRun}>
          Run now
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<Trash2 />}
          aria-label={`Remove ${t.title}`}
          title="Remove"
          onClick={onRemove}
        />
      </div>
    </li>
  );
}

type Kind = 'every' | 'cron' | 'event';

/** Add a scheduled brief: what it asks, for which project, and when it adds itself. */
function AddTrigger({
  projectId: filtered,
  onClose,
  onAdded,
}: {
  projectId: string | null;
  onClose: () => void;
  onAdded: () => void;
}) {
  const projects = useWorkspace((x) => x.projects);
  const act = useWork((x) => x.act);
  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState(filtered ?? projects[0]?.id ?? '');
  const [kind, setKind] = useState<Kind>('cron');
  const [minutes, setMinutes] = useState(60);
  const [cron, setCron] = useState('0 9 * * 1-5');
  const [event, setEvent] = useState<TriggerEvent>('pr_merged');
  const [anyProject, setAnyProject] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const when =
    kind === 'every'
      ? { everyMinutes: minutes }
      : kind === 'cron'
        ? { cron: cron.trim() }
        : { event, ...(anyProject ? { anyProject } : {}) };
  const ready = title.trim() && projectId && (kind !== 'cron' || cron.trim().split(/\s+/).length === 5);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await act(
        'triggers.add',
        { title: title.trim(), projectId, instructions, ...when },
        `${title.trim()} scheduled`,
      );
      onAdded();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Schedule a brief"
      description="It adds itself to the queue and waits its turn there. It never starts work on its own."
      width={560}
      footer={
        <>
          {error ? (
            <span className={s.err} role="alert">
              {error}
            </span>
          ) : (
            <span style={{ flex: 1 }} />
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ready} loading={busy} onClick={() => void save()}>
            Schedule brief
          </Button>
        </>
      }
    >
      <div className={s.form}>
        <div className={w.field}>
          <Label>Title</Label>
          <Input
            aria-label="Title"
            value={title}
            placeholder="Update dependencies"
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className={w.field}>
          <Label>Project</Label>
          <Select
            label="Project"
            value={projectId}
            onChange={setProjectId}
            options={projects.map((p) => ({ value: p.id, label: p.name, description: p.sub }))}
          />
        </div>
        <div className={w.field}>
          <Label>Adds itself</Label>
          <Segmented
            label="Adds itself"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'every', label: 'Every few minutes' },
              { value: 'cron', label: 'On a schedule' },
              { value: 'event', label: 'When something happens' },
            ]}
          />
        </div>
        {kind === 'every' ? (
          <div className={w.field}>
            <Label>Every</Label>
            <NumberField
              label="Every"
              value={minutes}
              onChange={setMinutes}
              min={5}
              max={60 * 24 * 31}
              unit="min"
            />
            <small className={s.help}>5 minutes at least.</small>
          </div>
        ) : kind === 'cron' ? (
          <div className={w.field}>
            <Label>Cron line</Label>
            <Input
              aria-label="Cron line"
              className={s.mono}
              value={cron}
              onChange={(e) => setCron(e.target.value)}
            />
            <small className={s.help}>Five fields in local time. 0 9 * * 1-5 is weekdays at 9:00.</small>
          </div>
        ) : (
          <div className={w.field}>
            <Label>Event</Label>
            <Select
              label="Event"
              value={event}
              onChange={(v) => setEvent(v as TriggerEvent)}
              options={TRIGGER_EVENTS.map((e) => ({ value: e, label: EVENT_LABEL[e] }))}
            />
            <Toggle checked={anyProject} onChange={setAnyProject} label="In any project, not only this one" />
          </div>
        )}
        <div className={w.field}>
          <Label>Brief</Label>
          <Textarea
            aria-label="Brief"
            rows={4}
            value={instructions}
            placeholder="What the agent should do each time"
            onChange={(e) => setInstructions(e.target.value)}
          />
        </div>
      </div>
    </Dialog>
  );
}
