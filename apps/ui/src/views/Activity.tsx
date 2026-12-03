import {
  Button,
  Dialog,
  Meta,
  Meter,
  Popover,
  SearchField,
  Segmented,
  SlotPips,
  Toggle,
} from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { ChevronDown, Flag } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  bytes,
  heavyTerminalsText,
  levelTone,
  pacingOn,
  percent,
  pressureWord,
  useGovernor,
  type ActivityEvent,
  type GovernorStatus,
  type TimelineWindow,
  type Usage,
} from '../data/governor';
import type { Project, Space } from '../data/sample';
import { useNeedsYou, useQueued } from '../data/counts';
import { useWorkspace } from '../data/workspace';
import { useUi } from '../store';
import a from './Activity.module.css';
import { LiveFlow } from './LiveFlow';
import { MemoryTimeline } from './MemoryTimeline';
import { UsageDialog } from './UsageDialog';
import { SlotsControl } from '../settings/SlotsControl';
import { ActivityFocus } from './ActivityFocus';
import { ActivityTime } from './ActivityTime';
import { ActivityDisk, ActivityLogs, ActivityRuns } from './ActivityReports';
import {
  AUTONOMY_LABEL,
  claudeAccountLabel,
  claudeAccountOf,
  isAutonomyLevel,
  isFeatureOn,
} from '@strukt/shared/browser';
import {
  claudeAccount,
  FLOW_POLL_MS,
  hoursText,
  isPlan,
  loadTimeDay,
  planName,
  resetsText,
  tightest,
  tokens,
  useActivity,
  windowLabel,
  type AccountWindow,
  type CallRow,
} from '../data/activity';
import { usePrefs } from '../data/prefs';
import { CONTENT_ID, TopBar } from '../shell/TopBar';

const WINDOWS: { value: TimelineWindow; label: string; title: string; since: string; ms: number }[] = [
  { value: '15m', label: '15m', title: 'last 15 minutes', since: '15 min ago', ms: 15 * 60_000 },
  { value: '1h', label: '1h', title: 'last hour', since: '60 min ago', ms: 60 * 60_000 },
  { value: '6h', label: '6h', title: 'last 6 hours', since: '6 hours ago', ms: 6 * 60 * 60_000 },
  { value: '24h', label: '24h', title: 'last 24 hours', since: '24 hours ago', ms: 24 * 60 * 60_000 },
];

const usd = (n: number) => `$${n.toFixed(2)}`;
const ago = (at: number, now: number) => {
  const m = Math.max(0, Math.round((now - at) / 60_000));
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
};
const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

type ActivityTab = 'overview' | 'time' | 'disk' | 'logs' | 'runs';
const TABS: { value: ActivityTab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'time', label: 'Time' },
  { value: 'disk', label: 'Disk' },
  { value: 'logs', label: 'Logs' },
  { value: 'runs', label: 'Runs' },
];

/** Activity: this Mac's memory, work slots, the engine, live flow, timeline, processes, events. */
export function Activity() {
  const status = useGovernor((s) => s.status);
  const usage = useGovernor((s) => s.usage);
  const timeline = useGovernor((s) => s.timeline);
  const window = useGovernor((s) => s.window);
  const setWindow = useGovernor((s) => s.setWindow);
  const { spaces, projects, engine, source } = useWorkspace();
  const queued = useQueued();
  const flow = useActivity((s) => s.flow);
  const failed = useActivity((s) => s.failed);
  const [usageOpen, setUsageOpen] = useState(false);
  const timeOn = useUi((s) => isFeatureOn(s.features, 'time'));
  const todayOn = useUi((s) => isFeatureOn(s.features, 'today'));
  const [tab, setTab] = useState<ActivityTab>('overview');
  const shownTab = tab === 'time' && !timeOn ? 'overview' : tab;
  const tabs = TABS.filter((t) => t.value !== 'time' || timeOn);

  useEffect(() => {
    if (source !== 'engine') return;
    const { refreshActivity } = useGovernor.getState();
    const refresh = () => {
      void refreshActivity();
      const span = WINDOWS.find((w) => w.value === useGovernor.getState().window)!.ms;
      void useActivity.getState().refreshFailed(Date.now() - span);
      void useActivity.getState().refreshToday();
    };
    refresh();
    const timer = setInterval(refresh, 5000);
    // Calls show in the Live flow within a second.
    const { refreshFlow } = useActivity.getState();
    void refreshFlow();
    const flowTimer = setInterval(() => void refreshFlow(), FLOW_POLL_MS);
    return () => {
      clearInterval(timer);
      clearInterval(flowTimer);
    };
  }, [source]);

  const win = WINDOWS.find((w) => w.value === window)!;
  return (
    <>
      <TopBar
        title="Activity"
        sub="Everything Strukt is doing on this Mac, live"
        center={
          <Segmented
            kind="tabs"
            label="Activity view"
            value={shownTab}
            onChange={setTab}
            options={tabs}
            controls={() => CONTENT_ID}
          />
        }
        actions={
          shownTab === 'overview' ? (
            <Segmented label="Time range" value={window} onChange={setWindow} options={WINDOWS} />
          ) : null
        }
      />
      <div className={a.body}>
        <Vitals
          status={status}
          engine={engine}
          onUsage={() => setUsageOpen(true)}
          onTime={timeOn ? () => setTab('time') : undefined}
        />
        <UsageDialog open={usageOpen} onOpenChange={setUsageOpen} spaces={spaces} projects={projects} />
        {shownTab === 'time' ? <ActivityTime projects={projects} source={source} /> : null}
        {shownTab === 'disk' ? <ActivityDisk projects={projects} /> : null}
        {shownTab === 'logs' ? <ActivityLogs /> : null}
        {shownTab === 'runs' ? <ActivityRuns spaces={spaces} /> : null}
        {shownTab === 'overview' ? (
          <>
            <LiveFlow
              spaces={spaces}
              projects={projects}
              usage={usage}
              status={status}
              flow={flow}
              queued={queued}
            />
            <MemoryTimeline
              status={status}
              points={timeline.points}
              events={timeline.events}
              span={win}
              text={(e) => eventText(e).message}
            />
            <div className={a.two}>
              <Processes spaces={spaces} projects={projects} usage={usage} status={status} />
              <Events events={[...timeline.events, ...failed.map(callEvent)]} spaces={spaces} />
            </div>
            {todayOn ? <ActivityFocus source={source} /> : null}
          </>
        ) : null}
      </div>
    </>
  );
}

function Vital({
  k,
  v,
  small,
  children,
  tone,
}: {
  k: ReactNode;
  v: ReactNode;
  small?: ReactNode;
  children?: ReactNode;
  tone?: string;
}) {
  return (
    <>
      <div className={a.k}>{k}</div>
      <div className={a.v} style={tone ? { color: `var(--${tone})` } : undefined}>
        {v} {small ? <small>{small}</small> : null}
      </div>
      {children}
    </>
  );
}

/** "5-hour 42%": a window's name without "limit", and its use. */
const short = (w: AccountWindow) => `${windowLabel(w).replace(/ limit$/, '')} ${percent(w.used)}`;

function Vitals({
  status,
  engine,
  onUsage,
  onTime,
}: {
  status: GovernorStatus;
  engine: string;
  onUsage: () => void;
  /** With the Time sheet feature on: your time today, opening Time. */
  onTime?: (() => void) | undefined;
}) {
  const [myDay, setMyDay] = useState<number | null>(null);
  useEffect(() => {
    if (!onTime) return;
    let off = false;
    const read = () =>
      void loadTimeDay(Date.now())
        .then((d) => !off && setMyDay(d.workingMinutes))
        .catch(() => {});
    read();
    const timer = setInterval(read, 60_000);
    return () => {
      off = true;
      clearInterval(timer);
    };
  }, [onTime]);
  const today = useActivity((s) => s.today);
  const showCost = usePrefs((s) => s.showCost);
  // On a plan, the plan's windows; with a key, the last rate-limit reading.
  const account = claudeAccount(today);
  const plan = isPlan(account) ? account! : null;
  const top = plan ? tightest(plan.windows) : null;
  const rate = plan ? null : today.rateLimits.find((r) => r.service === 'claude');
  const { memory, slots } = status;
  const t = memory.thresholds;
  const now = status.at;
  const gb = Math.round(memory.total / 1024 ** 3);
  const paused = status.frozen.length;
  return (
    <div className={a.vitals}>
      <div className={a.vital}>
        <Vital
          k={`This Mac (${gb} GB)`}
          v={`${percent(memory.free)} free`}
          small={[
            memory.level === 'ok' ? `pressure ${pressureWord(memory.pressure)}` : memory.level,
            pacingOn(status) ? null : 'pacing off',
          ]
            .filter(Boolean)
            .join(', ')}
        >
          <Meter
            className={a.bar}
            value={memory.free}
            tone={levelTone(memory.level)}
            ticks={[t.startAt, t.tightBelow, t.criticalBelow, t.emergencyBelow]}
            label="Free memory"
          />
        </Vital>
      </div>
      <div className={a.vital}>
        <Vital
          k="Swap"
          v={percent(memory.swap)}
          small={paused ? `${paused} paused to make room` : 'nothing paused'}
        >
          <Meter className={a.bar} value={memory.swap} tone="orange" label="Swap used" />
        </Vital>
      </div>
      <Popover
        label="Run at once"
        trigger={
          <button
            type="button"
            className={clsx(a.vital, a.vbtn)}
            aria-label="Work slots: change how many run at once"
          >
            <Vital
              k={
                <>
                  <span className={a.kt}>
                    Work slots:{' '}
                    {slots.mode === 'auto' ? `auto, up to ${slots.ceiling}` : `fixed, ${slots.fixed}`}
                  </span>
                  <ChevronDown className={a.more} aria-hidden="true" />
                </>
              }
              v={`${slots.used} / ${slots.capacity}`}
              small={
                [
                  slots.waiting?.length ? `${slots.waiting.length} waiting` : null,
                  slots.queuePaused ? 'queue paused' : null,
                ]
                  .filter(Boolean)
                  .join(', ') || undefined
              }
            >
              <span className={a.bar}>
                <SlotPips
                  capacity={slots.capacity}
                  used={Math.min(slots.used, slots.capacity)}
                  label={`${slots.used} of ${slots.capacity} slots in use`}
                />
              </span>
            </Vital>
          </button>
        }
      >
        <Capacity status={status} />
      </Popover>
      <div className={a.vital}>
        {engine === 'connected' ? (
          <Vital
            k="Engine"
            v="Running"
            tone="green"
            small={
              status.heldBy
                ? status.heldBy
                : status.lastStartAt
                  ? `last start ${ago(status.lastStartAt, now)}`
                  : status.keepingAwake
                    ? 'keeping the Mac awake'
                    : 'No queued work started yet'
            }
          />
        ) : (
          <Vital
            k="Engine"
            v={engine === 'connecting' ? 'Connecting' : 'Not connected'}
            small="sample data"
          />
        )}
      </div>
      {onTime ? (
        <button type="button" className={clsx(a.vital, a.vbtn)} onClick={onTime} aria-label="Your time today">
          <Vital
            k={
              <>
                <span className={a.kt}>Your time today</span>
                <span className={a.vmore}>Open ›</span>
              </>
            }
            v={myDay === null ? '—' : hoursText(myDay)}
          />
        </button>
      ) : null}
      <button
        type="button"
        className={clsx(a.vital, a.vbtn)}
        onClick={onUsage}
        aria-label="AI today: open usage details"
      >
        <Vital
          k={
            <>
              <span className={a.kt}>AI today</span>
              <span className={a.vmore}>Open ›</span>
            </>
          }
          v={showCost ? `${plan ? '≈ ' : ''}${usd(today.costUsd)}` : `${tokens(today.tokens)} tokens`}
          small={
            plan
              ? [plan.plan ? `${planName(plan.plan)} plan` : 'Your plan', showCost ? 'at API prices' : null]
                  .filter(Boolean)
                  .join(', ')
              : rate
                ? `${showCost ? 'est., ' : ''}rate limit ${percent(rate.used)}`
                : showCost
                  ? 'est.'
                  : undefined
          }
        >
          {top ? (
            <>
              <Meter className={a.bar} value={top.used} tone="blue" label={`${windowLabel(top)} used`} />
              <span className={a.windows}>
                <span>
                  {short(top)}
                  {top.resetsAt ? `, resets ${resetsText(top.resetsAt)}` : ''}
                </span>
                {plan!.windows.length > 1 ? (
                  <span>
                    {plan!.windows
                      .filter((w) => w !== top)
                      .map(short)
                      .join(', ')}
                  </span>
                ) : null}
              </span>
            </>
          ) : rate ? (
            <Meter className={a.bar} value={rate.used} tone="blue" label="Rate limit used" />
          ) : null}
        </Vital>
      </button>
    </div>
  );
}

/** The Work header's Capacity popover from the mock: Auto or Fixed, the queue switch, right now. */
export function Capacity({ status }: { status: GovernorStatus }) {
  const setSlots = useGovernor((s) => s.setSlots);
  const go = useUi((s) => s.go);
  const setSection = useUi((s) => s.setSettingsSection);
  const projects = useWorkspace((s) => s.projects);
  const needs = useNeedsYou().spaces;
  const { slots, memory } = status;
  // Of the spaces using a slot, those still setting up: "2 working, 1 setting up".
  const settingUp = useWorkspace(
    (s) => slots.running.filter((r) => s.spaces.find((x) => x.id === r.spaceId)?.status === 'setup').length,
  );
  const caps = Object.entries(slots.perProject)
    .map(([id, n]) => `${projects.find((p) => p.id === id)?.name ?? id} ${n}`)
    .join(', ');
  const room =
    slots.memoryAllows > 0 ? (
      <span style={{ color: 'var(--green-tx)' }}>room for {slots.memoryAllows} more</span>
    ) : (
      <span style={{ color: 'var(--yellow-tx)' }}>
        {status.heldBy ?? (pacingOn(status) ? 'waiting for memory' : 'every slot is in use')}
      </span>
    );
  return (
    <div className={a.cap} aria-label="Run at once" role="group">
      <div className={a.cph}>
        <b>Run at once</b>
        <small>How many spaces may work at the same time.</small>
      </div>
      <SlotsControl
        wide
        mode={slots.mode}
        ceiling={slots.ceiling}
        fixed={slots.fixed}
        onMode={(m) => void setSlots({ mode: m })}
        onNumber={(key, n) => void setSlots(key === 'queue.slots.ceiling' ? { ceiling: n } : { fixed: n })}
      />
      <div className={a.now}>
        <span className={a.lbl}>Right now</span>
        <div>
          {slots.used - settingUp} working, {settingUp ? `${settingUp} setting up, ` : ''}
          {needs} waiting for you <small>(doesn&apos;t use a slot)</small>
        </div>
        <div>
          Memory {percent(memory.free)} free, {room}
        </div>
        {slots.waiting?.length ? (
          <div className={a.waitLine} aria-label="Waiting for a slot">
            {slots.waiting.map((w) => (
              <span key={w.spaceId}>
                {w.place}. {w.title}
                {w.priority ? <Flag className={a.prio} aria-label="Priority" /> : null}
              </span>
            ))}
          </div>
        ) : null}
        <div className={a.note}>
          {pacingOn(status)
            ? 'Items with estimate 5 or more use two slots.'
            : 'Pacing is off, so only the slots set the pace. Priority spaces get a free slot first.'}
        </div>
      </div>
      <div className={a.row}>
        <span>
          <b>Start queued work</b>
          <small>Off holds new starts. Running work continues.</small>
        </span>
        <Toggle
          checked={!slots.queuePaused}
          onChange={(on) => void setSlots({ paused: !on })}
          aria-label="Start queued work"
        />
      </div>
      <div className={a.row}>
        <span>
          <b>Per-project limits</b>
          <small>{caps ? `${caps}, others no limit` : 'No limits'}</small>
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setSection('work');
            go({ view: 'settings' });
          }}
        >
          Edit
        </Button>
      </div>
    </div>
  );
}

const KIND_ROW: Record<string, string> = {
  agent: 'Claude agent',
  helper: 'helper',
  terminal: 'terminal',
};

function Processes({
  spaces,
  projects,
  usage,
  status,
}: {
  spaces: Space[];
  projects: Project[];
  usage: Usage | null;
  status: GovernorStatus;
}) {
  const offline = useWorkspace((s) => s.source) !== 'engine';
  const frozen = new Set(status.frozen.map((f) => f.id));
  const bySpace = new Map<string, Usage['groups']>();
  for (const g of usage?.groups ?? []) {
    if (!g.spaceId) continue;
    bySpace.set(g.spaceId, [...(bySpace.get(g.spaceId) ?? []), g]);
  }
  const order = (usage?.spaces ?? []).map((s) => s.spaceId);
  const own = (usage?.groups ?? []).filter((g) => !g.spaceId);
  return (
    <section className={a.card} aria-label="Processes">
      <div className={a.cardH}>
        <h2>Processes</h2>
        <div className={a.r}>
          {bytes(usage?.spaceBytes ?? status.spaceBytes)} in spaces, Strukt itself{' '}
          {bytes(usage?.struktBytes ?? status.struktBytes)}
        </div>
      </div>
      <table className={a.ptable}>
        <thead>
          <tr>
            <th>Process</th>
            <th className={a.num}>Memory</th>
            <th className={a.num}>CPU</th>
          </tr>
        </thead>
        <tbody>
          {order.map((id) => {
            const space = spaces.find((s) => s.id === id);
            const project = projects.find((p) => p.id === space?.projectId);
            return (
              <ProcessRows
                key={id}
                title={space?.title ?? id}
                sub={project?.name}
                rows={(bySpace.get(id) ?? []).map((g) => ({
                  id: g.id,
                  name: KIND_ROW[g.kind] ?? g.label,
                  memory: frozen.has(g.id) ? `${bytes(g.bytes)} paused` : bytes(g.bytes),
                  cpu: frozen.has(g.id) ? '—' : `${g.cpu}%`,
                }))}
              />
            );
          })}
          {own.length ? (
            <ProcessRows
              title="Strukt"
              rows={own.map((g) => ({ id: g.id, name: g.label, memory: bytes(g.bytes), cpu: `${g.cpu}%` }))}
            />
          ) : null}
          {!order.length && !own.length ? (
            <tr>
              <td colSpan={3} className={a.emptyCell}>
                {/* Without the engine there is no process list, only the totals above. */}
                {offline ? 'Connect to the engine to see this.' : 'Nothing is running in a space right now.'}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}

function ProcessRows({
  title,
  sub,
  rows,
}: {
  title: string;
  sub?: string;
  rows: { id: string; name: string; memory: string; cpu: string }[];
}) {
  return (
    <>
      <tr className={a.grp}>
        <td colSpan={3}>
          <Meta>
            {title}
            {sub ? <span>{sub}</span> : null}
          </Meta>
        </td>
      </tr>
      {rows.map((r) => (
        <tr key={r.id}>
          <td className={a.pname}>{r.name}</td>
          <td className={a.m}>{r.memory}</td>
          <td className={a.m}>{r.cpu}</td>
        </tr>
      ))}
    </>
  );
}

type Filter = 'all' | 'memory' | 'spaces';

/** A failed call as an Events row. Negative sequence numbers keep them apart from logged events. */
const callEvent = (c: CallRow, i: number): ActivityEvent => ({
  seq: -1 - i,
  at: c.endedAt ?? c.startedAt,
  type: 'call.failed',
  subjectId: c.spaceId,
  data: { service: c.service, name: c.name, error: c.error ?? '' },
});

/** An event in plain words: who, what, and its color. */
export function eventText(e: ActivityEvent, titleOf: (id: string) => string | undefined = () => undefined) {
  const d = e.data;
  const who = (e.subjectId && titleOf(e.subjectId)) || 'engine';
  const label = String(d.label ?? '');
  const free = d.free !== undefined ? ` (${String(d.free)}% free)` : '';
  switch (e.type) {
    case 'governor.level_changed':
      return d.to === 'ok'
        ? { who: 'engine', message: `Memory OK${free}`, tone: 'green' }
        : {
            who: 'engine',
            message: `${String(d.to)[0]!.toUpperCase()}${String(d.to).slice(1)}${free}`,
            tone: d.to === 'tight' ? 'yellow' : 'red',
          };
    case 'governor.froze':
      return { who: 'engine', message: `Paused ${label} (${bytes(Number(d.bytes ?? 0))})`, tone: 'yellow' };
    case 'governor.resumed':
      return { who: 'engine', message: `Memory OK for 10s, resumed ${label}`, tone: 'green' };
    case 'governor.killed':
      return { who: 'engine', message: `Stopped ${label}: memory stayed at emergency`, tone: 'red' };
    case 'governor.started':
      return { who, message: `Started from the queue${free}`, tone: 'green' };
    case 'governor.interrupted':
      return { who, message: 'Turn stopped to make room. The session is kept', tone: 'yellow' };
    case 'governor.hung_stopped':
      return { who, message: `Stopped ${label}: no CPU for 10 minutes`, tone: 'fg' };
    case 'governor.stray_stopped':
      return { who, message: `Stopped ${label}, left behind after archiving`, tone: 'fg' };
    case 'governor.terminals_heavy':
      return { who, message: heavyTerminalsText({ bytes: Number(d.bytes ?? 0) }), tone: 'yellow' };
    case 'governor.made_room':
      return { who, message: 'Started by you, made room for it', tone: 'cyan' };
    case 'governor.pacing':
      return d.on
        ? { who: 'engine', message: 'Pacing work by memory again', tone: 'green' }
        : { who: 'engine', message: 'Stopped pacing work by memory, slots set the pace', tone: 'yellow' };
    case 'space.priority_changed':
      return { who, message: d.priority ? 'Marked as priority' : 'No longer priority', tone: 'fg' };
    case 'space.autonomy_changed': {
      const to = isAutonomyLevel(d.to) ? AUTONOMY_LABEL[d.to] : String(d.to ?? '');
      return { who, message: `Approvals set to ${to}`, tone: d.to === 'full' ? 'yellow' : 'fg' };
    }
    case 'governor.editors':
      return { who: 'engine', message: d.asleep ? 'Idle editors asleep' : 'Editors awake', tone: 'fg-lo' };
    case 'space.created':
      return { who, message: d.manual === false ? 'Created from the queue' : 'Created by you', tone: 'cyan' };
    case 'space.ready':
      return { who, message: 'Set up and ready', tone: 'green' };
    case 'space.status_changed': {
      const to = String(d.to);
      const text: Record<string, [string, string]> = {
        waiting: ['Asked a question, slot freed', 'yellow'],
        working: ['Working', 'green'],
        paused: ['Paused', 'fg-lo'],
        in_review: ['Ready for review', 'blue'],
        done: ['Done', 'fg-lo'],
        blocked: ['Setup failed', 'red'],
        archived: ['Archived', 'fg-lo'],
      };
      const [message, tone] = text[to] ?? [`Now ${to.replace('_', ' ')}`, 'fg'];
      return { who, message, tone };
    }
    case 'queue.item_failed':
      return {
        who: String(d.title ?? 'queue'),
        message: `Couldn't start: ${String(d.message ?? '')}`,
        tone: 'red',
      };
    case 'queue.item_started':
      return { who, message: 'Started from the queue', tone: 'green' };
    case 'call.failed': {
      const service = String(d.service);
      const account = claudeAccountOf(service);
      const where = service.startsWith('mcp:')
        ? service.slice(4)
        : service === 'claude'
          ? 'Claude'
          : account
            ? claudeAccountLabel(account)
            : service;
      return {
        who: (e.subjectId && titleOf(e.subjectId)) || where,
        message: `${where}: ${String(d.name)} failed${d.error ? ` (${String(d.error).slice(0, 80)})` : ''}`,
        tone: 'red',
      };
    }
    case 'daemon.started':
      return { who: 'engine', message: 'Engine started', tone: 'fg' };
    case 'daemon.stopped':
      return { who: 'engine', message: 'Engine stopped', tone: 'fg-lo' };
    default:
      return { who, message: e.type, tone: 'fg' };
  }
}

/** How many events the card shows, as in the mock; View all lists the rest. */
const EVENTS_SHOWN = 7;

type EventRow = { e: ActivityEvent; t: ReturnType<typeof eventText> };

function useEventRows(events: ActivityEvent[], spaces: Space[], filter: Filter): EventRow[] {
  const titleOf = useMemo(() => {
    const m = new Map(spaces.map((s) => [s.id, s.title]));
    return (id: string) => m.get(id);
  }, [spaces]);
  return [...events]
    .sort((x, y) => y.at - x.at || y.seq - x.seq)
    .filter(
      (e) => e.type !== 'queue.item_started' && !(e.type === 'space.status_changed' && e.data.to === 'ready'),
    )
    .filter((e) =>
      filter === 'all'
        ? true
        : filter === 'memory'
          ? e.type.startsWith('governor.') && e.type !== 'governor.started'
          : !e.type.startsWith('governor.') || e.type === 'governor.started',
    )
    .map((e) => ({ e, t: eventText(e, titleOf) }));
}

function FilterSeg({ filter, onChange }: { filter: Filter; onChange: (f: Filter) => void }) {
  return (
    <Segmented
      label="Show events"
      value={filter}
      onChange={onChange}
      options={[
        { value: 'all', label: 'All' },
        { value: 'memory', label: 'Memory' },
        { value: 'spaces', label: 'Spaces' },
      ]}
    />
  );
}

function EventList({ rows, empty }: { rows: EventRow[]; empty: string }) {
  if (!rows.length) return <p className={a.emptyLine}>{empty}</p>;
  return (
    <>
      {rows.map(({ e, t }) => (
        <div key={e.seq}>
          <span className={a.tm}>{clock(e.at)}</span>
          <span className={a.who} style={{ color: `var(--${t.tone})` }}>
            {t.who}
          </span>
          <span>{t.message}</span>
        </div>
      ))}
    </>
  );
}

/** The mock's Events card: the latest few, and View all for the rest with search. */
function Events({ events, spaces }: { events: ActivityEvent[]; spaces: Space[] }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [all, setAll] = useState(false);
  const rows = useEventRows(events, spaces, filter);
  return (
    <section className={a.card} aria-label="Events">
      <div className={a.cardH}>
        <h2>Events</h2>
        <div className={a.r}>
          <FilterSeg filter={filter} onChange={setFilter} />
        </div>
      </div>
      <div className={a.ev}>
        <EventList rows={rows.slice(0, EVENTS_SHOWN)} empty="Nothing happened in this time range." />
      </div>
      {rows.length > EVENTS_SHOWN ? (
        <div className={a.evFoot}>
          <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
            View all {rows.length} events
          </Button>
        </div>
      ) : null}
      {all ? (
        <AllEvents events={events} spaces={spaces} filter={filter} onClose={() => setAll(false)} />
      ) : null}
    </section>
  );
}

/** Every event in the time range, with the filters, a search and its own scrolling. */
function AllEvents({
  events,
  spaces,
  filter: initial,
  onClose,
}: {
  events: ActivityEvent[];
  spaces: Space[];
  filter: Filter;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<Filter>(initial);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const rows = useEventRows(events, spaces, filter).filter(
    ({ t }) => !q || t.who.toLowerCase().includes(q) || t.message.toLowerCase().includes(q),
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Events" width={720}>
      <div className={a.evTools}>
        <FilterSeg filter={filter} onChange={setFilter} />
        <SearchField
          label="Search events"
          placeholder="Search events"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className={a.evSearch}
        />
      </div>
      <div className={clsx(a.ev, a.evAll)} aria-label="All events">
        <EventList rows={rows} empty={q ? 'No event matches.' : 'Nothing happened in this time range.'} />
      </div>
    </Dialog>
  );
}
