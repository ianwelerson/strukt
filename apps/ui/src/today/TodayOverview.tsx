/**
 * Home's Overview with Today (ADR 0078): a welcome at the top, then now and next (the meeting
 * and First up), today's calendar with the agent starts Strukt suggests, and setup cards for
 * what Today still needs. Everything else on the Overview follows below it. The parts are the
 * UI kit's, shared with the plugin's Today tab; this file reads the engine and passes the actions.
 *
 * Nothing here starts work by itself: agent starts wait for Approve, Join opens a link from
 * your click, and a setup card only opens the step you pick.
 */
import {
  Button,
  CalendarFoot,
  Dialog,
  FirstUpRow,
  FocusPill,
  MeetingBody,
  MeetingUpdate,
  NowPill,
  Panel,
  Pill,
  TodayAgenda,
  TodayCard,
  TodayCards,
  TodayEmpty,
  TodayGrid,
  TodayLater,
  TodayNotice,
  TodayPage,
  todayPanel,
  TodayRows,
  TodayWelcome,
  type AgendaRow,
  type WelcomeNote,
} from '@strukt/ui-kit';
import { clsx } from 'clsx';
import {
  BellOff,
  CalendarDays,
  CircleAlert,
  ClipboardList,
  Copy,
  Flag,
  MessageCircle,
  Moon,
  Sparkles,
  Sunset,
  Target,
  TriangleAlert,
  Video,
  WifiOff,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useQueuedItems } from '../data/counts';
import { useTravel } from '../travel/useTravel';
import home from '../home/Home.module.css';
import { useUi } from '../store';
import {
  clockTime,
  minutesText,
  NEED_LABEL,
  useToday,
  type BriefMeeting,
  type PlanEntry,
  type SetupCardId,
  type TodayView,
} from './useToday';

export { EverythingElse } from '@strukt/ui-kit';

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const STANDUP = /\b(stand-?up|daily|scrum)\b/i;

interface StandupLine {
  title: string;
  key?: string;
  pr?: number;
  reason?: string;
}
interface Update {
  text: string;
  since: number;
  facts: { done: StandupLine[]; inProgress: StandupLine[]; blocked: StandupLine[]; next?: StandupLine };
}

const line = (l: StandupLine) =>
  [l.title, l.key && !l.title.includes(l.key) ? `(${l.key})` : '', l.pr ? `PR #${l.pr}` : '']
    .filter(Boolean)
    .join(' ') + (l.reason ? `, ${l.reason}` : '');
const sentence = (lines: StandupLine[]) => (lines.length ? `${lines.map(line).join('. ')}.` : '');

/** The standup facts as the card's three sections. */
function updateSections(f: Update['facts']): [string, string][] {
  return (
    [
      ['Yesterday', sentence(f.done) || 'Nothing finished.'],
      ['Today', sentence([...f.inProgress, ...(f.next ? [f.next] : [])]) || 'Nothing in progress.'],
      ['Needs help', sentence(f.blocked)],
    ] as [string, string][]
  ).filter(([, v]) => v);
}

export function TodayOverview({ side }: { side: ReactNode }) {
  // What End the day would show from the Outbox: items with Send or Send again.
  const outboxWaiting = useTravel((t) => t.outbox.filter((o) => o.action).length);
  const view = useToday((st) => st.view);
  const focus = useToday((st) => st.focus);
  const error = useToday((st) => st.error);
  const offered = useToday((st) => st.endDayOffered);
  const skew = useToday((st) => st.skew);
  const load = useToday((st) => st.load);
  const startFocus = useToday((st) => st.startFocus);
  const stopFocus = useToday((st) => st.stopFocus);
  const openDialog = useUi((st) => st.openDialog);
  const queued = useQueuedItems();
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    void load();
    const stop = useToday.getState().follow();
    const t = setInterval(() => setClock(Date.now()), 30_000);
    return () => {
      stop();
      clearInterval(t);
    };
  }, [load]);

  if (error) return <p className={home.lo}>{error}</p>;
  if (!view) return null;
  const now = clock + skew;
  const { brief } = view;
  const hasCal = view.calendars > 0 && !brief.dayOff;
  const meetings = brief.meetings.filter((m) => !m.declined && !m.allDay);
  const current = meetings.find((m) => !m.block && m.start <= now && now < m.end);
  const next = meetings.find((m) => !m.block && m.start > now);
  const meeting = current ?? next;
  const evening = offered || Boolean(view.evening);
  const focusUntil = focus?.current?.endsAt;
  const pick = brief.seed;
  const pickQueued = pick
    ? queued?.find((q) => pick.ref === q.id || pick.ref === `queue:${q.id}`)
    : undefined;

  const notes: WelcomeNote[] = [];
  if (pick)
    notes.push({
      key: 'pick',
      icon: <Flag size={15} />,
      tone: 'accent',
      content: (
        <>
          You picked <b>{pick.title}</b> to start with
        </>
      ),
      ...(pickQueued
        ? {
            action: (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void bridge()
                    ?.write('queue.startNow', { itemId: pickQueued.id })
                    .then(() => load())
                }
              >
                Start it
              </Button>
            ),
          }
        : {}),
    });
  if (brief.overnight)
    notes.push({
      key: 'night',
      icon: <Moon size={15} />,
      content: (
        <>
          <b>Overnight</b> {brief.overnight}
        </>
      ),
    });
  if (brief.staleCalendarMs)
    notes.push({
      key: 'offline',
      icon: <WifiOff size={15} />,
      tone: 'warn',
      content: `Your calendar is from ${minutesText(Math.round(brief.staleCalendarMs / 60_000))} ago because you’re offline.`,
    });
  if (focusUntil)
    notes.push({
      key: 'focus',
      icon: <BellOff size={15} />,
      tone: 'accent',
      content: `Notifications wait until ${clockTime(focusUntil)}. Agents that need you still show here.`,
    });
  if (brief.dayOff)
    notes.push({
      key: 'dayoff',
      icon: <CalendarDays size={15} />,
      content: 'Today is a day off in your work days, so Strukt plans nothing and starts nothing.',
    });

  return (
    <TodayPage>
      <TodayWelcome
        date={`${new Date(now).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}, ${clockTime(now)}`}
        greeting={brief.greeting || 'Hello.'}
        summary={brief.headline}
        notes={notes}
        actions={
          brief.dayOff ? undefined : (
            <>
              {focusUntil ? (
                <>
                  <FocusPill icon={<Target size={14} aria-hidden="true" />}>
                    Focus until {clockTime(focusUntil)}
                  </FocusPill>
                  <Button size="sm" variant="ghost" onClick={() => void stopFocus()}>
                    End focus
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Target size={15} />}
                  onClick={() => void startFocus(50)}
                >
                  Focus for 50 min
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                icon={<ClipboardList size={15} />}
                onClick={() => openDialog({ kind: 'standup' })}
              >
                Standup
              </Button>
              {!evening ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Sunset size={15} />}
                  onClick={() => openDialog({ kind: 'endDay' })}
                >
                  End the day
                </Button>
              ) : null}
            </>
          )
        }
      />

      {evening && !brief.dayOff ? (
        <TodayCard
          kind="offer"
          icon={<Sunset size={20} />}
          title="Ready to end the day?"
          label="End the day"
          body={endDayBody(outboxWaiting)}
          actions={
            <Button variant="primary" onClick={() => openDialog({ kind: 'endDay' })}>
              End the day
            </Button>
          }
        />
      ) : null}

      {view.setup?.length ? <SetupCards cards={view.setup} /> : null}

      <TodayGrid
        left={
          <>
            {hasCal && meeting ? <MeetingPanel m={meeting} now={now} isNow={meeting === current} /> : null}
            {hasCal ? <CalendarPanel view={view} meetings={meetings} now={now} next={next} /> : null}
            {!hasCal ? <FirstUp view={view} /> : null}
          </>
        }
        right={
          <>
            {hasCal ? <FirstUp view={view} /> : null}
            <TodayLater>{side}</TodayLater>
          </>
        }
      />
    </TodayPage>
  );
}

/** What Today needs that isn't set up, each with one step and Hide. */
function SetupCards({ cards }: { cards: NonNullable<TodayView['setup']> }) {
  const go = useUi((st) => st.go);
  const setSection = useUi((st) => st.setSettingsSection);
  const setFeature = useUi((st) => st.setFeature);
  const [mac, setMac] = useState(false);
  const [busy, setBusy] = useState<SetupCardId | null>(null);
  const [note, setNote] = useState<{ id: SetupCardId; text: string } | null>(null);
  useEffect(() => {
    let live = true;
    void bridge()
      ?.macCalendars('status')
      .then((st) => live && setMac(Boolean(st.available)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const toSettings = () => {
    setSection('today');
    go({ view: 'settings' });
  };
  const run = async (id: SetupCardId, fn: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await fn();
      setNote(null);
      await useToday.getState().load();
    } catch (e) {
      setNote({ id, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  const hide = (id: SetupCardId) =>
    run(id, async () => {
      const values = (await bridge()?.query<Record<string, unknown>>('settings.get', {})) ?? {};
      const hidden = Array.isArray(values['today.hiddenCards'])
        ? (values['today.hiddenCards'] as string[])
        : [];
      await bridge()?.write('settings.set', {
        key: 'today.hiddenCards',
        value: [...new Set([...hidden, id])],
        scope: { scope: 'global' },
      });
    });
  const actions = (id: SetupCardId): ReactNode => {
    if (id === 'calendar')
      return mac ? (
        <>
          <Button size="sm" onClick={toSettings}>
            Add a calendar address
          </Button>
          <Button
            size="sm"
            variant="primary"
            loading={busy === id}
            onClick={() =>
              void run(id, async () => {
                await bridge()!.write('calendar.addMac', {});
                await bridge()!.macCalendars('request');
                await bridge()!.macCalendars('sync');
              })
            }
          >
            Use calendars on this Mac
          </Button>
        </>
      ) : (
        <Button size="sm" variant="primary" onClick={toSettings}>
          Connect a calendar
        </Button>
      );
    if (id === 'calendar_error')
      return (
        <>
          <Button
            size="sm"
            loading={busy === id}
            onClick={() => void run(id, () => bridge()!.write('calendar.sync', {}))}
          >
            Sync again
          </Button>
          <Button size="sm" variant="primary" onClick={toSettings}>
            Open Settings › Today
          </Button>
        </>
      );
    if (id === 'mentions')
      return (
        <Button size="sm" variant="primary" onClick={() => setFeature('people', true)}>
          Turn on Mentions
        </Button>
      );
    return null;
  };
  return (
    <TodayCards>
      {cards.map((c) => (
        <TodayCard
          key={c.id}
          kind={c.id === 'calendar_error' ? 'warn' : 'setup'}
          icon={
            c.id === 'mentions' ? (
              <MessageCircle size={20} />
            ) : c.id === 'calendar_error' ? (
              <CircleAlert size={20} />
            ) : (
              <CalendarDays size={20} />
            )
          }
          title={c.title}
          body={c.body}
          note={note?.id === c.id ? note.text : undefined}
          actions={
            <>
              <Button size="sm" variant="ghost" disabled={busy === c.id} onClick={() => void hide(c.id)}>
                Hide
              </Button>
              {actions(c.id)}
            </>
          }
        />
      ))}
    </TodayCards>
  );
}

function MeetingPanel({ m, now, isNow }: { m: BriefMeeting; now: number; isNow: boolean }) {
  const openDialog = useUi((st) => st.openDialog);
  const go = useUi((st) => st.go);
  const [update, setUpdate] = useState<Update | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const standup = STANDUP.test(m.title);
  const write = async () => {
    setBusy(true);
    try {
      setUpdate((await bridge()?.query<Update>('standup.draft', { format: 'plain' })) ?? null);
    } finally {
      setBusy(false);
    }
  };
  // During the standup, the update is ready in the card.
  useEffect(() => {
    if (!isNow || !standup || update) return;
    let live = true;
    void bridge()
      ?.query<Update>('standup.draft', { format: 'plain' })
      .then((u) => live && setUpdate(u))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [isNow, standup, update]);
  const left = Math.max(0, Math.round((m.end - now) / 60_000));
  const until = Math.max(0, Math.round((m.start - now) / 60_000));
  const when = isNow
    ? `Until ${clockTime(m.end)}, ${minutesText(left)} left`
    : `${until <= 0 ? 'Now' : `In ${minutesText(until)}`}, at ${clockTime(m.start)}`;
  const kind = (k: string) =>
    k === 'pr' ? 'PR' : k === 'ticket' ? 'Ticket' : k === 'issue' ? 'Issue' : 'Space';
  return (
    <Panel
      className={clsx(todayPanel.meeting, isNow && todayPanel.now)}
      head={
        <>
          <h2>{isNow ? 'In a meeting' : 'Next meeting'}</h2>
          {isNow ? <NowPill /> : null}
        </>
      }
      right={isNow ? `Started ${clockTime(m.start)}` : minutesText(Math.round((m.end - m.start) / 60_000))}
      aria-label={isNow ? 'In a meeting' : 'Next meeting'}
    >
      <MeetingBody
        icon={<Video size={19} />}
        title={m.title}
        when={when}
        chips={m.links.map((l) => ({
          key: l.ref,
          kind: kind(l.kind),
          label: l.label,
          onOpen: () => {
            if (l.kind === 'space') go({ space: l.ref.replace(/^space:/, '') });
            else if (l.url) window.open(l.url, '_blank', 'noopener');
            else openDialog({ kind: 'meeting', uid: m.uid });
          },
        }))}
        actions={
          <>
            {standup ? (
              update ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Sparkles size={14} />}
                  loading={busy}
                  onClick={() => void write()}
                >
                  Write my update
                </Button>
              )
            ) : (
              <Button
                size="sm"
                variant="ghost"
                icon={<Sparkles size={14} />}
                onClick={() => openDialog({ kind: 'meeting', uid: m.uid })}
              >
                Prep notes
              </Button>
            )}
            {m.joinUrl ? (
              <Button
                size="sm"
                variant={isNow ? 'primary' : 'default'}
                icon={<Video size={15} />}
                onClick={() => window.open(m.joinUrl, '_blank', 'noopener')}
              >
                Join
              </Button>
            ) : null}
          </>
        }
      />
      {update ? (
        <MeetingUpdate
          icon={<Sparkles size={13} />}
          since={`From your work since ${new Date(update.since).toLocaleDateString('en-US', { weekday: 'long' })}`}
          sections={updateSections(update.facts)}
          actions={
            <>
              <Button size="sm" variant="ghost" loading={busy} onClick={() => void write()}>
                Write again
              </Button>
              <Button
                size="sm"
                icon={<Copy size={13} />}
                onClick={() =>
                  void navigator.clipboard?.writeText(update.text).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  })
                }
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </>
          }
        />
      ) : null}
    </Panel>
  );
}

type Row = AgendaRow & { at: number; endAt: number; entry?: PlanEntry; uid?: string };

/** Today's calendar as rows: meetings, blocked time, free gaps and the agent starts. */
function agendaRows(
  meetings: readonly BriefMeeting[],
  blocks: readonly { start: number; end: number; minutes: number }[],
  starts: readonly PlanEntry[],
): Row[] {
  const meetingAt = (at: number) => meetings.find((m) => !m.block && m.start >= at);
  const rows: Row[] = [
    ...meetings.map((m): Row => {
      const length = minutesText(Math.round((m.end - m.start) / 60_000));
      const meta = m.block
        ? `Blocked on your calendar, ${length}`
        : [m.place, (m.people ?? 0) > 1 ? `${m.people} people` : null, length].filter(Boolean).join(', ');
      return {
        key: m.uid,
        uid: m.uid,
        at: m.start,
        endAt: m.end,
        time: clockTime(m.start),
        kind: m.block ? 'block' : 'meet',
        title: m.title,
        meta,
      };
    }),
    ...blocks.map((b): Row => ({
      key: `free:${b.start}`,
      at: b.start,
      endAt: b.end,
      time: clockTime(b.start),
      kind: 'free',
      title: `Free, ${minutesText(b.minutes)}`,
    })),
    ...starts.map((e): Row => {
      const during = meetingAt(e.at);
      return {
        key: e.id,
        at: e.at,
        endAt: e.at + 60_000,
        time: clockTime(e.at),
        kind: 'agent',
        title: `Start ${e.title}`,
        meta: during ? `From Queued, works while you’re in ${during.title}` : 'From Queued',
        entry: e,
      };
    }),
  ];
  return rows.sort((a, b) => a.at - b.at || (a.kind === 'free' ? -1 : b.kind === 'free' ? 1 : 0));
}

function CalendarPanel({
  view,
  meetings,
  now,
  next,
}: {
  view: TodayView;
  meetings: BriefMeeting[];
  now: number;
  next: BriefMeeting | undefined;
}) {
  const approve = useToday((st) => st.approve);
  const change = useToday((st) => st.change);
  const [confirming, setConfirming] = useState(false);
  const plan = view.plan;
  const starts = (plan?.entries ?? []).filter((e) => e.kind === 'start');
  const held = new Map((plan?.held ?? []).map((h) => [h.entryId, h.reason]));
  const status = plan?.status;
  const say = (n: number) => `${n} agent ${n === 1 ? 'start' : 'starts'}`;
  const list = starts.map((e) => `${e.title} at ${clockTime(e.at)}`);
  const listText = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? '');
  const agentPill = (e: PlanEntry) => {
    if (status !== 'approved') return <Pill tone="muted">Suggested</Pill>;
    if (held.has(e.id)) return <Pill tone="orange">{held.get(e.id)}</Pill>;
    return <Pill tone="green">{e.at <= now ? 'Started' : 'Approved'}</Pill>;
  };
  const rows = agendaRows(meetings, view.blocks, starts).map((r): AgendaRow => {
    const on = (r.kind === 'meet' || r.kind === 'block') && r.at <= now && now < r.endAt;
    const past = r.endAt <= now && !(r.entry && held.has(r.entry.id));
    return {
      key: r.key,
      time: r.time,
      kind: r.kind,
      title: r.title,
      ...(r.meta ? { meta: r.meta } : {}),
      ...(on ? { state: 'on' as const } : past ? { state: 'past' as const } : {}),
      end: (
        <>
          {on ? <NowPill /> : next && r.uid === next.uid ? <Pill tone="muted">Next</Pill> : null}
          {r.entry ? agentPill(r.entry) : null}
          {r.entry && r.entry.at > now ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Take out: ${r.entry.title}`}
              onClick={() => void change(r.entry!.id, { remove: true })}
            >
              Take out
            </Button>
          ) : null}
        </>
      ),
    };
  });
  return (
    <Panel
      className={todayPanel.calendar}
      title="Today’s calendar"
      count={meetings.length}
      right={
        starts.length && status === 'proposed' ? (
          <>
            <span>{say(starts.length)} suggested</span>
            <Button size="sm" variant="primary" aria-haspopup="dialog" onClick={() => setConfirming(true)}>
              Approve…
            </Button>
          </>
        ) : status === 'approved' && starts.length ? (
          <Pill tone="green">Starts approved</Pill>
        ) : status === 'stale' && starts.length ? (
          <Pill tone="yellow">Calendar changed</Pill>
        ) : null
      }
      aria-label="Today’s calendar"
    >
      {status === 'stale' && starts.length ? (
        <TodayNotice
          icon={<TriangleAlert size={15} />}
          action={
            <Button size="sm" variant="primary" aria-haspopup="dialog" onClick={() => setConfirming(true)}>
              Approve the new {starts.length === 1 ? 'start' : 'starts'}…
            </Button>
          }
        >
          {plan?.difference?.length
            ? `${plan.difference.join('. ')}.`
            : 'Your calendar changed, so the starts moved.'}
        </TodayNotice>
      ) : null}
      {!meetings.length && !starts.length ? (
        <TodayEmpty icon={<CalendarDays size={16} aria-hidden="true" />}>
          Nothing on your calendar today. Your time stays free.
        </TodayEmpty>
      ) : (
        <TodayAgenda rows={rows} agentIcon={<Sparkles size={12} aria-hidden="true" />} />
      )}
      <CalendarFoot icon={<CalendarDays size={14} aria-hidden="true" />}>
        {`From ${view.calendar?.name ?? 'your calendar'}`}
        {view.calendar?.syncedAt ? `, synced ${clockTime(view.calendar.syncedAt)}` : ''}
      </CalendarFoot>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Start ${starts.length} ${starts.length === 1 ? 'agent' : 'agents'} today?`}
        description={`Strukt starts ${listText}, each one only when memory allows.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setConfirming(false);
                void approve();
              }}
            >
              Approve {starts.length === 1 ? '1 start' : `${starts.length} starts`}
            </Button>
          </>
        }
      >
        <p className={home.lo}>
          You can take a start back until it begins. If your calendar changes, Strukt asks again.
        </p>
      </Dialog>
    </Panel>
  );
}

function FirstUp({ view }: { view: TodayView }) {
  const snooze = useToday((st) => st.snooze);
  const go = useUi((st) => st.go);
  const items = view.brief.items.slice(0, 5);
  if (!items.length) return null;
  return (
    <Panel
      className={todayPanel.firstUp}
      title="First up"
      count={`${items.length} of ${view.brief.itemCount}`}
      right={
        <button
          type="button"
          className={home.link}
          onClick={() => document.getElementById('needs-you')?.scrollIntoView({ behavior: 'smooth' })}
        >
          All that needs you
        </button>
      }
      rows
      aria-label="First up"
    >
      <TodayRows>
        {items.map((i) => (
          <FirstUpRow
            key={i.key}
            needs={i.needs}
            label={NEED_LABEL[i.needs]}
            waiting={i.blocking}
            title={i.title}
            meta={i.sources
              .map((x) => x.label ?? x.kind)
              .slice(0, 2)
              .join(', ')}
            actions={
              <>
                <Button size="sm" variant="ghost" onClick={() => void snooze(i.key)}>
                  Snooze
                </Button>
                {i.spaceId ? (
                  <Button size="sm" onClick={() => go({ space: i.spaceId! })}>
                    Open
                  </Button>
                ) : i.url ? (
                  <Button size="sm" onClick={() => window.open(i.url, '_blank', 'noopener')}>
                    Open
                  </Button>
                ) : null}
              </>
            }
          />
        ))}
      </TodayRows>
    </Panel>
  );
}

/** The End the day card's line, with how much waits in the Outbox. */
export function endDayBody(outbox: number): string {
  if (!outbox) return 'Close what’s done and pick tomorrow’s first item. Nothing waits in the Outbox.';
  return `Close what’s done, see the ${outbox === 1 ? 'one thing' : `${outbox} things`} waiting in the Outbox and pick tomorrow’s first item.`;
}
