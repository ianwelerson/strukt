import { isFeatureOn } from '@strukt/shared/browser';
import {
  Button,
  Meter,
  Panel,
  PanelRow,
  PhaseTicks,
  QueueNumber,
  RowText,
  SlotPips,
  Vital,
  Vitals,
} from '@strukt/ui-kit';
import { CircleCheck, Plus } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { byStatus } from '../data/sample';
import { openSpaces, useNeedsYou, useSlots, useStateCounts, useQueuedItems } from '../data/counts';
import { useActivity, useTodayUsage } from '../data/activity';
import { usePrefs } from '../data/prefs';
import { trackLabel, trackOf } from '../data/track';
import { StatePill } from './StatePill';
import { levelTone, useGovernor } from '../data/governor';
import { useWorkspace } from '../data/workspace';
import { ProjectAvatar, StatusDot } from '../shell/Avatar';
import { useUi } from '../store';
import styles from './Home.module.css';
import { HomeMark, NeedsYouList, waitingWithoutCard } from './NeedsYou';
import { SpacesToday } from './SpacesToday';
import { EverythingElse, TodayOverview } from '../today/TodayOverview';
import { PeoplePanel } from '../today/People';
import { useHome } from './useHome';

/** How often Overview reads again when no event said so. */
const OVERVIEW_IDLE_MS = 15_000;

/**
 * Overview: the vitals, what needs you, every open space's day, the morning brief and the queue.
 * Its counts come from data/counts, the same ones the sidebar, status bar and Activity show.
 * With Home's chat beside it, the chat takes the side column.
 */
export function Overview({ chat }: { chat?: ReactNode } = {}) {
  const overview = useHome((s) => s.overview);
  const load = useHome((s) => s.loadOverview);
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const spaces = useWorkspace((s) => s.spaces);
  const projects = useWorkspace((s) => s.projects);
  const source = useWorkspace((s) => s.source);
  const features = useUi((s) => s.features);
  const go = useUi((s) => s.go);
  const openDialog = useUi((s) => s.openDialog);
  const setTab = useUi((s) => s.setHomeTab);
  const needYou = useNeedsYou();
  const counts = useStateCounts();
  const slots = useSlots();
  const memory = useGovernor((s) => s.status.memory);
  const queuedItems = useQueuedItems();
  const refreshCounts = useWorkspace((s) => s.refreshCounts);
  const showCost = usePrefs((s) => s.showCost);
  useTodayUsage(source === 'engine');
  const today = useActivity((s) => s.today);
  useEffect(() => {
    void load();
    // Read again when the engine says something changed (a space, the Inbox, a PR, the Outbox,
    // the day), at most once per burst, and every 15 s for what has no event yet (the queue,
    // tracker items).
    let soon: ReturnType<typeof setTimeout> | undefined;
    const off = window.strukt?.onEngineEvent?.((e) => {
      if (e.type.startsWith('governor.')) return;
      clearTimeout(soon);
      soon = setTimeout(() => void load(), 300);
    });
    const t = setInterval(() => void load(), OVERVIEW_IDLE_MS);
    return () => {
      off?.();
      clearTimeout(soon);
      clearInterval(t);
    };
  }, [load]);
  const project = (id: string) => projects.find((p) => p.id === id);
  const n = overview?.needsYou;
  const bare = waitingWithoutCard(spaces, n).length;
  const cards = n ? n.inbox.length + bare + n.reviews.length + n.work.length + n.home.length : 0;
  const open = byStatus(spaces).filter((s) => s.status !== 'done');
  const done = spaces.length - openSpaces(spaces);
  const freePct = Math.round(memory.free * 100);
  const work = isFeatureOn(features, 'work');
  const activity = isFeatureOn(features, 'activity');
  const toActivity = activity ? () => go({ view: 'activity' }) : undefined;
  const brief = overview?.brief ?? null;
  const todayOn = isFeatureOn(features, 'today') && source === 'engine';
  // Read out when what waits on you changes, so a screen reader hears it without looking.
  const srStatus = (
    <p className={styles.srOnly} role="status">
      {cards
        ? `${needYou.spaces} ${needYou.spaces === 1 ? 'space needs' : 'spaces need'} you, ${cards} ${cards === 1 ? 'item' : 'items'} in all`
        : 'Nothing needs you'}
    </p>
  );
  const vitals = (
    <Vitals label="Right now">
      <Vital
        lead={<StatusDot status="needs" />}
        value={needYou.spaces}
        label={needYou.spaces === 1 ? 'Space needs you' : 'Spaces need you'}
      />
      <Vital
        lead={<StatusDot status="working" />}
        value={counts.working}
        label={counts.settingUp ? `Working, ${counts.settingUp} setting up` : 'Working'}
      />
      <Vital
        value={`${freePct}% free`}
        label={`Memory, ${memory.level === 'ok' ? 'normal' : memory.level}`}
        trail={<Meter value={memory.free} tone={levelTone(memory.level)} size="sm" label="Free memory" />}
        onClick={toActivity}
      />
      <Vital
        value={`${counts.working} of ${slots.capacity}`}
        label={['Running', slots.queuePaused ? 'queue paused' : null, slots.pacing ? null : 'pacing off']
          .filter(Boolean)
          .join(', ')}
        trail={
          <SlotPips
            capacity={slots.capacity}
            used={Math.min(counts.working, slots.capacity)}
            variant="dots"
            label={`${counts.working} of ${slots.capacity} running`}
          />
        }
        onClick={toActivity}
      />
      {showCost && source !== 'none' ? (
        <Vital value={`$${today.costUsd.toFixed(2)}`} label="AI today" onClick={toActivity} />
      ) : null}
    </Vitals>
  );
  const needsPanel = (
    <Panel
      id="needs-you"
      title="Needs you"
      count={cards}
      right={cards ? 'Oldest first' : null}
      rows={cards > 0}
      aria-label="Needs you"
    >
      {cards ? (
        <NeedsYouList
          needs={n!}
          spaces={spaces}
          project={project}
          reviews={isFeatureOn(features, 'reviews')}
          onReload={() => void load()}
          onChat={() => setTab('chat')}
        />
      ) : (
        <div className={styles.calm}>
          <CircleCheck size={22} aria-hidden="true" />
          <span className={styles.calmT}>Nothing needs you</span>
          <span className={styles.lo}>
            {counts.working
              ? `${counts.working} ${counts.working === 1 ? 'space is' : 'spaces are'} working. You'll see it here when it asks.`
              : 'Spaces show here when they ask you something.'}
          </span>
        </div>
      )}
    </Panel>
  );
  const spacesPanel =
    overview?.today && open.length ? (
      <SpacesToday
        today={overview.today}
        spaces={open}
        project={project}
        onOpen={(id) => go({ space: id })}
      />
    ) : (
      <Panel
        title="Spaces"
        count={open.length}
        right={done ? `${done} done` : null}
        rows={open.length > 0}
        fill
        aria-label="Spaces"
      >
        {open.length ? (
          open.map((s) => {
            const p = project(s.projectId);
            return (
              <PanelRow key={s.id} className={styles.spaceRow}>
                <button type="button" className={styles.rowLink} onClick={() => go({ space: s.id })}>
                  {p ? <ProjectAvatar project={p} size={24} /> : null}
                  <RowText
                    title={s.title}
                    meta={
                      <>
                        <PhaseTicks steps={trackOf(s)} label={trackLabel(s)} />
                        <span>{[p?.name, s.ticket ?? s.branch].filter(Boolean).join(', ')}</span>
                      </>
                    }
                  />
                </button>
                <StatePill space={s} />
              </PanelRow>
            );
          })
        ) : (
          <div className={styles.calm}>
            <span className={styles.calmT}>No open spaces</span>
            <span className={styles.lo}>
              Start one for any piece of work. It gets its own branch and editor.
            </span>
            <Button
              size="sm"
              variant="primary"
              icon={<Plus size={14} />}
              onClick={() => openDialog({ kind: 'newSpace' })}
            >
              New space
            </Button>
          </div>
        )}
      </Panel>
    );
  const briefPanel = brief ? (
    <Panel
      head={
        <>
          <HomeMark />
          <h2>Morning brief</h2>
        </>
      }
      right={`Written at ${new Date(brief.at).toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      })}`}
      aria-label="Morning brief"
    >
      <p className={styles.briefText}>{briefText(brief.text)}</p>
      {/* The brief is a note from the morning: what waits now comes from the live list. */}
      <p className={styles.briefNow}>
        {cards
          ? `Now ${cards} ${cards === 1 ? 'thing waits' : 'things wait'} on you, listed under Needs you.`
          : 'Nothing waits on you now.'}
      </p>
      <button type="button" className={`${styles.link} ${styles.briefAsk}`} onClick={() => setTab('chat')}>
        Ask Home about it
      </button>
    </Panel>
  ) : null;
  const queuedPanel = work ? (
    <Panel
      title="Queued"
      count={queuedItems?.length ?? 0}
      rows={Boolean(queuedItems?.length)}
      right={
        <Button
          size="sm"
          icon={<Plus size={12} />}
          title="Add to queue"
          onClick={() => openDialog({ kind: 'queue', mode: 'brief' })}
        >
          Add
        </Button>
      }
      foot={
        queuedItems?.length ? (
          <>
            <button type="button" className={styles.link} onClick={() => go({ view: 'work' })}>
              Open Work
            </button>
            <span className={styles.grow} />
            <span>Starts on its own when memory allows</span>
          </>
        ) : undefined
      }
      aria-label="Queued"
    >
      {queuedItems?.length ? (
        queuedItems.map((q, i) => {
          const p = project(q.projectId);
          return (
            <PanelRow key={q.id}>
              <QueueNumber n={i + 1} />
              <RowText title={q.title} meta={<span>{p?.name}</span>} />
              <Button
                size="sm"
                disabled={preview}
                onClick={() =>
                  void act('queue.startNow', { itemId: q.id }).then(() => {
                    void load();
                    void refreshCounts();
                  })
                }
              >
                Start now
              </Button>
            </PanelRow>
          );
        })
      ) : (
        <div className={styles.calmStart}>
          <span className={styles.calmT}>The queue is empty</span>
          <span className={styles.lo}>
            Queue a ticket or a brief. It starts on its own when a slot and memory are free.
          </span>
          <Button size="sm" variant="primary" onClick={() => openDialog({ kind: 'queue', mode: 'brief' })}>
            Add to queue
          </Button>
        </div>
      )}
    </Panel>
  ) : null;
  const people = isFeatureOn(features, 'people') && source === 'engine';

  // Today on: the welcome and the day first, then everything else (ADR 0078).
  if (todayOn)
    return (
      <div className={styles.overview}>
        {srStatus}
        <TodayOverview
          side={
            <>
              {queuedPanel}
              {people ? <PeoplePanel /> : null}
            </>
          }
        />
        <EverythingElse />
        {vitals}
        <div className={chat ? styles.cols : styles.restCols}>
          <div className={styles.stack}>
            {needsPanel}
            {chat ? spacesPanel : null}
          </div>
          {chat ? (
            <aside className={styles.sideChat} aria-label="Home chat">
              {chat}
            </aside>
          ) : (
            <div className={styles.stack}>{spacesPanel}</div>
          )}
        </div>
      </div>
    );

  return (
    <div className={styles.overview}>
      {srStatus}
      {vitals}

      <div className={styles.cols}>
        <div className={styles.stack}>
          {needsPanel}
          {people ? <PeoplePanel /> : null}
          {spacesPanel}
        </div>

        {chat ? (
          <aside className={styles.sideChat} aria-label="Home chat">
            {chat}
          </aside>
        ) : work || brief ? (
          <div className={styles.stack}>
            {briefPanel}
            {queuedPanel}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The brief as Home wrote it, without the chat's lead-in: the panel's title says what it is. */
function briefText(text: string): string {
  const body = text.replace(/^Since you last looked:\s*/, '');
  return body ? body[0]!.toUpperCase() + body.slice(1) : text;
}
