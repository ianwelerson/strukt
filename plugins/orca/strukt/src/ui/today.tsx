// The Today tab (Strukt's ADR 0078): your day in one place, laid out like Home's Today on the
// Mac with the UI kit's day parts. A welcome, setup cards with Hide, the next meeting, today's
// calendar with the agent starts to approve, First up, review requests and failing checks, and
// the Meeting and Standup views. Every answer comes from the worker; nothing here reaches the
// network. Join opens a meeting link only from your click, and Start now, Create and Approve
// each ask first.
import { useEffect, useState } from 'react';
import {
  BellOff,
  CalendarDays,
  CircleAlert,
  Copy,
  ExternalLink,
  Flag,
  KeyRound,
  Info,
  RefreshCw,
  Sparkles,
  TriangleAlert,
  Video,
} from 'lucide-react';
import {
  Button,
  CalendarFoot,
  Dialog,
  FirstUpRow,
  Input,
  MeetingBody,
  NowPill,
  Panel,
  PanelRow,
  Pill,
  RowText,
  Segmented,
  Textarea,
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
  type Tone,
  type WelcomeNote,
} from '@strukt/ui-kit';
import type {
  StandupFormatName,
  TodayCheck,
  TodayItemView,
  TodayMeetingView,
  TodaySetupId,
  TodayTabView,
} from '../protocol';
import { orca } from './kit';

const NEED: Record<TodayItemView['needs'], { label: string; tone: Tone }> = {
  answer: { label: 'Answer', tone: 'yellow' },
  review: { label: 'Review', tone: 'purple' },
  fix: { label: 'Fix', tone: 'red' },
  start: { label: 'Start', tone: 'blue' },
  read: { label: 'Read', tone: 'muted' },
};

const time = (ms: number) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const minutes = (m: number) =>
  m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;

/** Opens a link from a click. Orca asks before a host the plugin wasn't allowed. */
async function openLink(url: string, say: (m: string) => void) {
  const r = await orca.shell?.openExternal(url).catch(() => ({ opened: false as const }));
  if (r && !r.opened) say('Orca didn’t open the link.');
}

type Sub = 'day' | 'meeting' | 'standup';
const STANDUP = /\b(stand-?up|daily|scrum)\b/i;

export function TodayTab() {
  const [view, setView] = useState<TodayTabView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sub, setSub] = useState<Sub>('day');
  const [meetingUid, setMeetingUid] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [confirm, setConfirm] = useState<null | {
    title: string;
    body: string;
    action: string;
    run: () => Promise<void>;
  }>(null);

  const load = async () => {
    try {
      setView(await orca.plugin.request('today.view'));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void load();
    const sub = orca.plugin.on('engine.changed', () => void load());
    return () => sub.dispose();
  }, []);

  if (error) return <p className="sk-err">{error}</p>;
  if (!view) return <p className="sk-note">Reading your day…</p>;

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) setNote(done);
      await load();
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  const now = view.now;
  const hasCal = view.calendar.connected && !view.dayOff;
  const meetings = view.meetings.filter((m) => !m.declined && !m.allDay);
  const current = meetings.find((m) => !m.block && m.start <= now && now < m.end);
  const next = meetings.find((m) => !m.block && m.start > now);
  const meeting = current ?? next;
  const starts = (view.plan?.entries ?? []).filter((e) => e.kind === 'start');
  const status = view.plan?.status;
  const listText = (() => {
    const list = starts.map((e) => `${e.title} at ${time(e.at)}`);
    return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? '');
  })();
  const approve = () =>
    setConfirm({
      title: `Start ${starts.length} ${starts.length === 1 ? 'agent' : 'agents'} today?`,
      body: `Strukt starts ${listText}, each one only when memory allows. You can take a start back until it begins. If your calendar changes, Strukt asks again.`,
      action: `Approve ${starts.length === 1 ? '1 start' : `${starts.length} starts`}`,
      run: () => act(() => orca.plugin.request('today.approve'), 'Approved. Starts wait for their times.'),
    });
  const hide = (id: TodaySetupId) => void act(() => orca.plugin.request('today.hide', { id, hidden: true }));
  const openMeeting = (uid: string) => {
    setMeetingUid(uid);
    setSub('meeting');
  };

  const notes: WelcomeNote[] = [];
  if (view.seed)
    notes.push({
      key: 'pick',
      icon: <Flag size={15} />,
      tone: 'accent',
      content: (
        <>
          You picked <b>{view.seed.title}</b> to start with
        </>
      ),
    });
  if (view.undelivered)
    notes.push({
      key: 'alerts',
      icon: <BellOff size={15} />,
      tone: 'warn',
      content: `${view.undelivered} meeting alerts didn’t show in Orca.`,
    });
  if (view.dayOff)
    notes.push({
      key: 'dayoff',
      icon: <CalendarDays size={15} />,
      content: 'Today is a day off in your work days, so Strukt plans nothing and starts nothing.',
    });
  if (note) notes.push({ key: 'note', icon: <Info size={15} />, content: note });

  const agenda: AgendaRow[] = [
    ...meetings.map((m) => {
      const length = minutes(Math.round((m.end - m.start) / 60_000));
      const meta = m.block
        ? `Blocked on your calendar, ${length}`
        : [m.place, (m.people ?? 0) > 1 ? `${m.people} people` : null, length].filter(Boolean).join(', ');
      const on = m.start <= now && now < m.end;
      return {
        sort: m.start,
        row: {
          key: m.uid,
          time: time(m.start),
          kind: m.block ? ('block' as const) : ('meet' as const),
          title: m.title,
          meta,
          ...(on ? { state: 'on' as const } : m.end <= now ? { state: 'past' as const } : {}),
          end: on ? <NowPill /> : next?.uid === m.uid ? <Pill tone="muted">Next</Pill> : undefined,
        },
      };
    }),
    ...view.blocks.map((b) => ({
      sort: b.start - 0.5,
      row: {
        key: `free:${b.start}`,
        time: time(b.start),
        kind: 'free' as const,
        title: `Free, ${minutes(b.minutes)}`,
      },
    })),
    ...starts.map((e) => {
      const during = meetings.find((m) => !m.block && m.start >= e.at);
      return {
        sort: e.at,
        row: {
          key: e.id,
          time: time(e.at),
          kind: 'agent' as const,
          title: `Start ${e.title}`,
          meta: during ? `From Queued, works while you’re in ${during.title}` : 'From Queued',
          end: (
            <>
              {status !== 'approved' ? (
                <Pill tone="muted">Suggested</Pill>
              ) : e.held ? (
                <Pill tone="orange">{e.held}</Pill>
              ) : (
                <Pill tone="green">{e.at <= now ? 'Started' : 'Approved'}</Pill>
              )}
              {e.at > now ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Take out: ${e.title}`}
                  onClick={() =>
                    void act(() => orca.plugin.request('today.change', { entryId: e.id, remove: true }))
                  }
                >
                  Take out
                </Button>
              ) : null}
            </>
          ),
        },
      };
    }),
  ]
    .sort((a, b) => a.sort - b.sort)
    .map((x) => x.row as AgendaRow);

  const firstUp = view.items.length ? (
    <Panel
      className={todayPanel.firstUp}
      title="First up"
      count={`${Math.min(5, view.items.length)} of ${view.itemCount}`}
      rows
      aria-label="First up"
    >
      <TodayRows>
        {view.items.slice(0, 5).map((i) => (
          <FirstUpRow
            key={i.key}
            needs={i.needs}
            label={NEED[i.needs].label}
            waiting={i.blocking}
            title={i.title}
            meta={i.sources.slice(0, 2).join(', ')}
            actions={
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void act(
                      () => orca.plugin.request('today.snooze', { key: i.key, minutes: 60 }),
                      'Snoozed for an hour.',
                    )
                  }
                >
                  Snooze
                </Button>
                {i.url ? (
                  <Button
                    size="sm"
                    icon={<ExternalLink size={13} />}
                    onClick={() => void openLink(i.url!, setNote)}
                  >
                    Open
                  </Button>
                ) : null}
              </>
            }
          />
        ))}
      </TodayRows>
    </Panel>
  ) : null;

  return (
    <div className="sk-stack" id="today-panel">
      <TodayPage>
        <TodayWelcome
          date={`${new Date(now).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}, ${time(now)}`}
          greeting={view.greeting}
          summary={view.headline}
          notes={notes}
          actions={
            <Segmented<Sub>
              label="Today"
              kind="tabs"
              value={sub}
              onChange={setSub}
              options={[
                { value: 'day', label: 'Your day' },
                { value: 'meeting', label: 'Meeting' },
                { value: 'standup', label: 'Standup' },
              ]}
            />
          }
        />

        {sub === 'day' ? (
          <>
            {view.setup.length || connecting ? (
              <TodayCards>
                {view.setup.map((c) => (
                  <TodayCard
                    key={c.id}
                    kind={c.id === 'calendar' ? 'setup' : 'warn'}
                    icon={
                      c.id === 'github' ? (
                        <KeyRound size={20} />
                      ) : c.id === 'calendar_error' ? (
                        <CircleAlert size={20} />
                      ) : (
                        <CalendarDays size={20} />
                      )
                    }
                    title={c.title}
                    body={c.id === 'github' ? `${c.body} In a terminal, run gh auth login.` : c.body}
                    actions={
                      <>
                        <Button size="sm" variant="ghost" onClick={() => hide(c.id)}>
                          Hide
                        </Button>
                        {c.id === 'calendar' ? (
                          <Button size="sm" variant="primary" onClick={() => setConnecting(true)}>
                            Connect a calendar
                          </Button>
                        ) : null}
                        {c.id === 'calendar_error' ? (
                          <>
                            <Button size="sm" onClick={() => setConnecting(true)}>
                              Change the address
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => void act(() => orca.plugin.request('today.sync'), 'Read again.')}
                            >
                              Sync again
                            </Button>
                          </>
                        ) : null}
                        {c.id === 'github' ? (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                              void act(() => orca.plugin.request('today.sync'), 'Checked again.')
                            }
                          >
                            Check again
                          </Button>
                        ) : null}
                      </>
                    }
                  />
                ))}
                {connecting ? (
                  <ConnectCalendar
                    onDone={async () => {
                      setConnecting(false);
                      await load();
                    }}
                    onCancel={() => setConnecting(false)}
                  />
                ) : null}
              </TodayCards>
            ) : null}

            <TodayGrid
              left={
                <>
                  {hasCal && meeting ? (
                    <Panel
                      className={todayPanel.meeting}
                      head={
                        <>
                          <h2>{meeting === current ? 'In a meeting' : 'Next meeting'}</h2>
                          {meeting === current ? <NowPill /> : null}
                        </>
                      }
                      right={
                        meeting === current
                          ? `Started ${time(meeting.start)}`
                          : minutes(Math.round((meeting.end - meeting.start) / 60_000))
                      }
                      aria-label={meeting === current ? 'In a meeting' : 'Next meeting'}
                    >
                      <MeetingBody
                        icon={<Video size={19} />}
                        title={meeting.title}
                        when={
                          meeting === current
                            ? `Until ${time(meeting.end)}, ${minutes(Math.max(0, Math.round((meeting.end - now) / 60_000)))} left`
                            : `In ${minutes(Math.max(1, Math.round((meeting.start - now) / 60_000)))}, at ${time(meeting.start)}`
                        }
                        chips={meeting.links.map((l) => ({
                          key: l.ref,
                          kind:
                            l.kind === 'pr'
                              ? 'PR'
                              : l.kind === 'ticket'
                                ? 'Ticket'
                                : l.kind === 'issue'
                                  ? 'Issue'
                                  : 'Workspace',
                          label: l.label,
                          onOpen: () => (l.url ? void openLink(l.url, setNote) : openMeeting(meeting.uid)),
                        }))}
                        actions={
                          <>
                            {STANDUP.test(meeting.title) ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Sparkles size={14} />}
                                onClick={() => setSub('standup')}
                              >
                                Write my update
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Sparkles size={14} />}
                                onClick={() => openMeeting(meeting.uid)}
                              >
                                Prep notes
                              </Button>
                            )}
                            {meeting.joinUrl ? (
                              <Button
                                size="sm"
                                variant={meeting === current ? 'primary' : 'default'}
                                icon={<Video size={15} />}
                                onClick={() => void openLink(meeting.joinUrl!, setNote)}
                              >
                                Join
                              </Button>
                            ) : null}
                          </>
                        }
                      />
                    </Panel>
                  ) : null}
                  {hasCal ? (
                    <Panel
                      className={todayPanel.calendar}
                      title="Today’s calendar"
                      count={meetings.length}
                      right={
                        starts.length && status === 'proposed' ? (
                          <>
                            <span>
                              {starts.length} agent {starts.length === 1 ? 'start' : 'starts'} suggested
                            </span>
                            <Button size="sm" variant="primary" aria-haspopup="dialog" onClick={approve}>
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
                            <Button size="sm" variant="primary" aria-haspopup="dialog" onClick={approve}>
                              Approve the new {starts.length === 1 ? 'start' : 'starts'}…
                            </Button>
                          }
                        >
                          {view.plan?.difference?.length
                            ? `${view.plan.difference.join('. ')}.`
                            : 'Your calendar changed, so the starts moved.'}
                        </TodayNotice>
                      ) : null}
                      {agenda.length ? (
                        <TodayAgenda rows={agenda} agentIcon={<Sparkles size={12} aria-hidden="true" />} />
                      ) : (
                        <TodayEmpty icon={<CalendarDays size={16} aria-hidden="true" />}>
                          Nothing on your calendar today. Your time stays free.
                        </TodayEmpty>
                      )}
                      <CalendarFoot
                        icon={<CalendarDays size={14} aria-hidden="true" />}
                        action={
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<RefreshCw size={13} />}
                            onClick={() => void act(() => orca.plugin.request('today.sync'), 'Read again.')}
                          >
                            Read again
                          </Button>
                        }
                      >
                        {`From ${view.calendar.name ?? 'your calendar'}`}
                        {view.calendar.syncedAt ? `, synced ${time(view.calendar.syncedAt)}` : ''}
                        {view.calendar.notes.length ? `. ${view.calendar.notes.join(' ')}` : ''}
                      </CalendarFoot>
                    </Panel>
                  ) : null}
                  {!hasCal ? firstUp : null}
                </>
              }
              right={
                <>
                  {hasCal ? firstUp : null}
                  <TodayLater>
                    <ReviewsAndChecks
                      view={view}
                      onOpen={(key, start, label) =>
                        start
                          ? setConfirm({
                              title: `Start ${label} now?`,
                              body: 'Strukt adds it to Queued and starts a workspace for it right away, without waiting its turn.',
                              action: 'Start now',
                              run: () =>
                                act(
                                  () => orca.plugin.request('today.openAsWorkspace', { key, start: true }),
                                  'Started a workspace.',
                                ),
                            })
                          : void act(
                              () => orca.plugin.request('today.openAsWorkspace', { key, start: false }),
                              'Added to Queued.',
                            )
                      }
                    />
                  </TodayLater>
                </>
              }
            />
          </>
        ) : null}

        {sub === 'meeting' ? (
          <MeetingView uid={meetingUid ?? meeting?.uid ?? null} say={setNote} confirm={setConfirm} />
        ) : null}
        {sub === 'standup' ? <StandupView items={view.items} say={setNote} /> : null}
      </TodayPage>

      <Dialog
        open={Boolean(confirm)}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.title ?? ''}
        description={confirm?.body ?? ''}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                void c?.run();
              }}
            >
              {confirm?.action ?? 'Confirm'}
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </div>
  );
}

function ConnectCalendar({ onDone, onCancel }: { onDone: () => Promise<void>; onCancel: () => void }) {
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Panel title="Connect a calendar">
      <p className="sk-note">
        Paste your calendar’s secret address in iCal format. Google Calendar, iCloud and Outlook each have one
        in their settings. Strukt keeps it in Orca’s encrypted plugin secrets.
      </p>
      <div className="sk-form-row">
        <Input
          type="password"
          autoComplete="off"
          aria-label="Calendar address"
          placeholder="https://calendar.example.com/…/basic.ics"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!address.trim() || busy}
          onClick={() => {
            setBusy(true);
            void orca.plugin
              .request('today.setCalendar', { address })
              .then(async () => {
                setAddress('');
                setError(null);
                await onDone();
              })
              .catch((e: Error) => setError(e.message))
              .finally(() => setBusy(false));
          }}
        >
          Connect
        </Button>
      </div>
      {error ? <p className="sk-err">{error}</p> : null}
    </Panel>
  );
}

function ReviewsAndChecks({
  view,
  onOpen,
}: {
  view: TodayTabView;
  onOpen: (key: string, start: boolean, label: string) => void;
}) {
  return (
    <Panel title="Reviews and failing checks" count={view.reviews.length + view.checks.length} rows>
      {view.github ? <p className="sk-note">{view.github}</p> : null}
      {view.reviews.map((r) => (
        <PanelRow key={r.key}>
          <Pill tone="purple">Review</Pill>
          <RowText
            title={r.title}
            meta={`Waiting since ${new Date(r.since).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`}
          />
          <span className="sk-row-actions">
            <Button size="sm" variant="ghost" onClick={() => onOpen(r.key, false, r.title)}>
              Add to Queued
            </Button>
            <Button size="sm" onClick={() => onOpen(r.key, true, r.title)}>
              Start now
            </Button>
          </span>
        </PanelRow>
      ))}
      {view.checks.map((c: TodayCheck) => (
        <PanelRow key={c.key}>
          <Pill tone="red">Checks</Pill>
          <RowText
            title={c.title}
            meta={c.where === 'pr' ? `${c.repo}, your pull request` : `${c.repo}, default branch`}
          />
          <span className="sk-row-actions">
            <Button size="sm" variant="ghost" onClick={() => onOpen(c.key, false, c.title)}>
              Add to Queued
            </Button>
            <Button size="sm" onClick={() => onOpen(c.key, true, c.title)}>
              Start now
            </Button>
          </span>
        </PanelRow>
      ))}
      {!view.github && !view.reviews.length && !view.checks.length ? (
        <p className="sk-empty">No review requests and no failing checks.</p>
      ) : null}
    </Panel>
  );
}

function MeetingView({
  uid,
  say,
  confirm,
}: {
  uid: string | null;
  say: (m: string) => void;
  confirm: (c: { title: string; body: string; action: string; run: () => Promise<void> }) => void;
}) {
  const [m, setM] = useState<TodayMeetingView | null>(null);
  const [notes, setNotes] = useState('');
  const [link, setLink] = useState('');
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    if (!uid) return;
    try {
      const v = await orca.plugin.request('today.meeting', { uid });
      setM(v);
      setNotes(v.notes);
      setTarget((t) => t || v.targets[0]?.id || '');
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => void load(), [uid]);
  if (!uid) return <p className="sk-empty">Pick a meeting under Your day.</p>;
  if (error) return <p className="sk-err">{error}</p>;
  if (!m) return <p className="sk-note">Reading the meeting…</p>;
  return (
    <div className="sk-stack">
      <Panel
        title={m.meeting.title}
        right={
          m.meeting.joinUrl ? (
            <Button size="sm" variant="primary" onClick={() => void openLink(m.meeting.joinUrl!, say)}>
              Join
            </Button>
          ) : null
        }
        rows
      >
        <p className="sk-note">
          {m.meeting.time}, until {time(m.meeting.end)}
        </p>
        {m.links.map((l) => (
          <PanelRow key={l.ref}>
            <Pill tone={l.addedBy === 'you' ? 'blue' : 'muted'}>
              {l.kind === 'pr'
                ? 'PR'
                : l.kind === 'space'
                  ? 'Workspace'
                  : l.kind === 'issue'
                    ? 'Issue'
                    : 'Ticket'}
            </Pill>
            <RowText
              title={l.title ?? l.label}
              meta={l.needs ? NEED[l.needs].label : l.addedBy === 'you' ? 'You linked it' : 'From the invite'}
            />
            <span className="sk-row-actions">
              {l.url ? (
                <Button size="sm" variant="ghost" onClick={() => void openLink(l.url!, say)}>
                  Open
                </Button>
              ) : null}
              {l.addedBy === 'you' ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void orca.plugin.request('today.link', { uid, ref: l.ref, remove: true }).then(load)
                  }
                >
                  Unlink
                </Button>
              ) : null}
            </span>
          </PanelRow>
        ))}
        <div className="sk-form-row">
          <Input
            aria-label="Link to"
            placeholder="A ticket key, a PR link or owner/repo#123"
            value={link}
            onChange={(e) => setLink(e.target.value)}
          />
          <Button
            disabled={!link.trim()}
            onClick={() => {
              const ref = link.trim();
              const normalized = /^https:\/\/github\.com\/.+\/pull\/\d+/.test(ref)
                ? `pr:${ref.toLowerCase()}`
                : /^[\w.-]+\/[\w.-]+#\d+$/.test(ref)
                  ? `issue:${ref.toLowerCase()}`
                  : ref.toUpperCase();
              void orca.plugin.request('today.link', { uid, ref: normalized }).then(() => {
                setLink('');
                return load();
              });
            }}
          >
            Link to…
          </Button>
        </div>
      </Panel>

      <Panel title="Notes">
        <Textarea
          aria-label="Meeting notes"
          rows={8}
          placeholder="Paste your notes. Lines like - [ ] Do this, Action: that, or Sam will … become ticket drafts."
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        <div className="sk-actions">
          <Button
            onClick={() =>
              void orca.plugin
                .request('today.saveNotes', { uid, text: notes })
                .then(load)
                .catch((e: Error) => say(e.message))
            }
          >
            Find action items
          </Button>
        </div>
      </Panel>

      <Panel title="Ticket drafts" count={m.drafts.length} rows>
        {m.targets.length ? (
          <div className="sk-form-row">
            <label className="sk-label" htmlFor="today-target">
              Create in
            </label>
            <select
              id="today-target"
              className="sk-select"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              {m.targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className="sk-note">
            Connect Linear, or open a project with a GitHub remote, to create tickets.
          </p>
        )}
        {m.drafts.map((d) => (
          <PanelRow key={d.id}>
            <RowText
              title={d.title}
              meta={
                d.state === 'created'
                  ? `Created ${d.created?.key ?? ''}`
                  : d.owner
                    ? `For ${d.owner}`
                    : 'Draft'
              }
            />
            <span className="sk-row-actions">
              {d.state === 'created' && d.created?.url ? (
                <Button size="sm" variant="ghost" onClick={() => void openLink(d.created!.url!, say)}>
                  Open
                </Button>
              ) : d.state !== 'created' && target ? (
                <Button
                  size="sm"
                  onClick={() =>
                    confirm({
                      title: `Create “${d.title}”?`,
                      body: `It goes to ${m.targets.find((t) => t.id === target)?.label ?? 'your tracker'}, with the note lines it came from.`,
                      action: 'Create',
                      run: async () => {
                        try {
                          const r = await orca.plugin.request('today.createTicket', {
                            uid,
                            draftId: d.id,
                            target,
                          });
                          say(`Created ${r.key}.`);
                          await load();
                        } catch (e) {
                          say((e as Error).message);
                        }
                      },
                    })
                  }
                >
                  Create
                </Button>
              ) : null}
            </span>
          </PanelRow>
        ))}
        {!m.drafts.length ? (
          <p className="sk-empty">No drafts yet. Paste notes and find action items.</p>
        ) : null}
      </Panel>
    </div>
  );
}

function StandupView({ items, say }: { items: TodayItemView[]; say: (m: string) => void }) {
  const [format, setFormat] = useState<StandupFormatName>('plain');
  const [text, setText] = useState('');
  const [pick, setPick] = useState('');
  useEffect(() => {
    void orca.plugin
      .request('standup.draft', { format })
      .then((r) => setText(r.text))
      .catch((e: Error) => say(e.message));
  }, [format]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      say('Copied.');
    } catch {
      // The frame may refuse the clipboard: select the text for you to copy.
      const el = document.getElementById('today-standup') as HTMLTextAreaElement | null;
      el?.focus();
      el?.select();
      say('Press ⌘C to copy it.');
    }
  };
  return (
    <div className="sk-stack">
      <Panel
        title="Standup"
        right={
          <span className="sk-row-actions">
            <Segmented<StandupFormatName>
              label="Format"
              value={format}
              onChange={setFormat}
              options={[
                { value: 'plain', label: 'Plain' },
                { value: 'markdown', label: 'Markdown' },
                { value: 'chat', label: 'Chat' },
              ]}
            />
            <Button size="sm" variant="primary" onClick={() => void copy()}>
              <Copy size={13} /> Copy
            </Button>
          </span>
        }
      >
        <Textarea id="today-standup" aria-label="Standup" rows={10} readOnly value={text} />
        <p className="sk-note">Nothing posts. Copy it where your team keeps standups.</p>
      </Panel>
      <Panel title="Tomorrow’s first item">
        <div className="sk-form-row">
          <select
            className="sk-select"
            aria-label="Tomorrow’s first item"
            value={pick}
            onChange={(e) => setPick(e.target.value)}
          >
            <option value="">Pick one</option>
            {items.map((i) => (
              <option key={i.key} value={i.key}>
                {i.title}
              </option>
            ))}
          </select>
          <Button
            disabled={!pick}
            onClick={() =>
              void orca.plugin
                .request('standup.pick', { ref: pick })
                .then(() => say('It shows in tomorrow’s brief.'))
            }
          >
            Pick it
          </Button>
        </div>
      </Panel>
    </div>
  );
}
