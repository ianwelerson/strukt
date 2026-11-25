import { useWorkFocus } from './focus';
import { Button, Dialog, Menu, Popover, Segmented, ServiceLogo, Tooltip } from '@strukt/ui-kit';
import { useGovernor } from '../data/governor';
import { TravelPill } from '../travel/TravelStatus';
import { Capacity } from '../views/Activity';
import { clsx } from 'clsx';
import {
  CalendarClock,
  Check,
  ChevronDown,
  FileText,
  LayoutGrid,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Ticket,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useWorkspace } from '../data/workspace';
import { Scheduled } from './Scheduled';
import { ProjectAvatar } from '../shell/Avatar';
import { useUi } from '../store';
import {
  ago,
  COLUMNS,
  lookOf,
  type EngineSpaceStatus,
  type WorkCard,
  type WorkColumn,
  type WorkNotice,
} from './types';
import { reviewStateOf, STATE_TONE_OF, STATE_WORD, type SpaceState } from '../data/spaceState';
import { useWork } from './useWork';
import w from './Work.module.css';
import { BarSep, TopBar } from '../shell/TopBar';

/** The tracker's priority on a card: urgent and high stand out, the rest stay quiet. */
const PRIORITY_CHIP: Record<'urgent' | 'high' | 'medium' | 'low', string | undefined> = {
  urgent: w.chipUrgent,
  high: w.chipHigh,
  medium: w.chipQuiet,
  low: w.chipQuiet,
};

const HINTS: Record<WorkColumn, (paused: boolean) => string> = {
  todo: () => 'Assigned to you. Drag to the queue',
  next: (paused) => (paused ? 'Paused, nothing new starts' : 'Starts top to bottom as slots free up'),
  progress: () => 'A space was started for it',
  review: () => 'PR open for review',
  done: () => 'Merged or closed in the last 7 days',
};

/**
 * A space's pill: the tone for its dot and the readable text token for its word (AA on the
 * pill's tint in every theme). One word, one tone: Needs you is always yellow.
 */
const SPACE_TONE: Partial<Record<EngineSpaceStatus, [dot: string, text: string]>> = {
  working: ['var(--green)', 'var(--green-tx)'],
  setting_up: ['var(--cyan)', 'var(--cyan-tx)'],
  new: ['var(--cyan)', 'var(--cyan-tx)'],
  waiting: ['var(--yellow)', 'var(--yellow-tx)'],
  ready: ['var(--yellow)', 'var(--yellow-tx)'],
  blocked: ['var(--red)', 'var(--red-tx)'],
  in_review: ['var(--blue)', 'var(--blue-tx)'],
  paused: ['var(--orange)', 'var(--orange-tx)'],
  done: ['var(--fg-lo)', 'var(--fg-lo)'],
};

/** The pill's colors for a PR state's tone, as the sidebar and the bar color it. */
const PR_TONE: Record<(typeof STATE_TONE_OF)[SpaceState], [dot: string, text: string]> = {
  yellow: ['var(--yellow)', 'var(--yellow-tx)'],
  green: ['var(--green)', 'var(--green-tx)'],
  blue: ['var(--blue)', 'var(--blue-tx)'],
  orange: ['var(--orange)', 'var(--orange-tx)'],
  red: ['var(--red)', 'var(--red-tx)'],
  cyan: ['var(--cyan)', 'var(--cyan-tx)'],
  muted: ['var(--fg-lo)', 'var(--fg-lo)'],
};

/** Strukt's word for a space's state: the pill on a card always says this, never the tracker's. */
const SPACE_WORD: Partial<Record<EngineSpaceStatus, string>> = {
  new: 'Setting up',
  setting_up: 'Setting up',
  ready: 'Needs you',
  blocked: 'Setup failed',
  working: 'Working',
  waiting: 'Needs you',
  paused: 'Paused for memory',
  in_review: 'In review',
  done: 'Done',
};

/** A provider's logo (the kit's ServiceLogo), or a dot for no ticket. */
export function ProviderIcon({
  provider,
  size = 'md',
  name,
  mcpServer,
  hints = [],
}: {
  provider: string | null;
  size?: 'sm' | 'md' | 'big';
  name?: string;
  /** An MCP server's id: without a known logo, its website's favicon shows. */
  mcpServer?: string;
  /** More that names the service: an MCP server's command or URL. */
  hints?: readonly (string | null | undefined)[];
}) {
  if (!provider)
    return (
      <span
        className={clsx(w.prov, size === 'sm' && w.provSm, size === 'big' && w.provBig, w.provNone)}
        title="Brief, no ticket"
        aria-hidden="true"
      >
        <FileText size={size === 'big' ? 16 : 11} />
      </span>
    );
  return (
    <ServiceLogo
      name={lookOf(provider, name).name}
      hints={[provider, name, ...hints]}
      mcpServer={mcpServer}
      size={size === 'sm' ? 15 : size === 'big' ? 28 : 18}
      decorative
    />
  );
}

/** Settings › Connections, where trackers are connected, mapped and signed in. */
function openIntegrations() {
  useUi.getState().setSettingsSection('connections');
  useUi.getState().go({ view: 'settings' });
}

/**
 * Why Work has no tracker items (or what keeps some out), with the one thing to do about it:
 * connect a tracker, map one connected through MCP, sign in again, or fetch again.
 */
export function NoticeBar({ notice }: { notice: WorkNotice }) {
  const { act, refresh, refreshing, setToast } = useWork();
  const [busy, setBusy] = useState(false);
  const action = notice.action;
  async function run() {
    if (!action) return;
    if (action.kind === 'refresh') return void refresh();
    if (action.kind !== 'map' || !action.serverId) return openIntegrations();
    setBusy(true);
    try {
      const done = await act<{ result: string; server: { displayName: string } }>('mcp.autoMap', {
        id: action.serverId,
      });
      // Something unclear: its card shows the proposal to confirm.
      if (done.result === 'mapped') setToast(`${done.server.displayName} is mapped. Its issues load now.`);
      else openIntegrations();
    } catch {
      openIntegrations();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={w.notice} role="status" data-reason={notice.reason}>
      <span>{notice.text}</span>
      {action ? (
        <Button
          size="sm"
          variant={action.kind === 'refresh' ? 'ghost' : 'primary'}
          loading={busy || (action.kind === 'refresh' && refreshing)}
          onClick={() => void run()}
        >
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}

/** Work: briefs you write and items assigned to you, in five columns. */
export function WorkView() {
  const { board, load, refresh, refreshing, error, toast, setToast, act } = useWork();
  const projects = useWorkspace((s) => s.projects);
  const source = useWorkspace((s) => s.source);
  const openDialog = useUi((s) => s.openDialog);
  const go = useUi((s) => s.go);
  const [provider, setProvider] = useState('all');
  const [projectId, setProjectId] = useState('all');
  const [query, setQuery] = useState('');
  const [confirm, setConfirm] = useState<WorkCard | null>(null);
  const [, tick] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  // An item another screen asked for: scroll to it and focus it once it is on the board.
  const focusId = useWorkFocus((s) => s.id);
  useEffect(() => {
    if (!focusId) return;
    const el = boardRef.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(focusId)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    el.focus();
    useWorkFocus.setState({ id: null });
  });

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      void load();
      tick((n) => n + 1);
    }, 5000);
    return () => clearInterval(timer);
  }, [load, source]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(t);
  }, [toast, setToast]);

  const cards = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (board?.cards ?? []).filter(
      (c) =>
        (provider === 'all' || (provider === 'none' ? !c.provider : c.provider === provider)) &&
        (projectId === 'all' || c.projectId === projectId) &&
        (!q || `${c.key ?? ''} ${c.title}`.toLowerCase().includes(q)),
    );
  }, [board, provider, projectId, query]);

  const providers = useMemo(() => {
    const ids = new Set([
      ...(board?.sources ?? []).map((s) => s.provider),
      ...Object.keys(board?.counts ?? {}),
    ]);
    ids.delete('none');
    return [...ids];
  }, [board]);
  // The provider chips count what the project filter leaves, so each number matches its cards.
  const { total, counts } = useMemo(() => {
    const all = board?.cards ?? [];
    if (projectId === 'all') return { total: all.length, counts: board?.counts ?? {} };
    const inProject = all.filter((c) => c.projectId === projectId);
    const counts: Record<string, number> = {};
    for (const c of inProject) counts[c.provider ?? 'none'] = (counts[c.provider ?? 'none'] ?? 0) + 1;
    return { total: inProject.length, counts };
  }, [board, projectId]);
  const project = projects.find((p) => p.id === projectId);

  const startNow = (c: WorkCard) => {
    const label = c.key ?? c.title;
    if (c.queueItemId)
      void act('queue.startNow', { itemId: c.queueItemId }, `Starting ${label} now`).catch(() => {});
    else if (c.workItemId)
      void act(
        'work.start',
        { workItemId: c.workItemId, ...(c.projectId ? { projectId: c.projectId } : {}) },
        `Starting ${label} now`,
      ).catch(() => {});
  };
  const addToQueue = (c: WorkCard, focus?: 'deps' | 'instructions') => {
    if (c.queueItemId)
      openDialog({ kind: 'queue', mode: 'edit', itemId: c.queueItemId, ...(focus ? { focus } : {}) });
    else if (c.workItemId)
      openDialog({ kind: 'queue', mode: 'item', workItemId: c.workItemId, ...(focus ? { focus } : {}) });
  };
  /** Queued with defaults (drag from Todo); a brief saved for later just goes back in line. */
  const queueWithDefaults = async (c: WorkCard, toIndex: number) => {
    const label = c.key ?? c.title;
    let itemId = c.queueItemId;
    if (itemId) await act('queue.queueAgain', { itemId });
    else if (c.workItemId) {
      if (!c.projectId) return addToQueue(c);
      itemId = (await act<{ id: string }>('queue.addItem', { workItemId: c.workItemId })).id;
    }
    if (itemId) await act('queue.move', { itemId, toIndex }, `${label} added to the queue with defaults`);
  };
  const backToTodo = (c: WorkCard) => {
    if (!c.queueItemId) return;
    const label = c.key ?? c.title;
    if (c.workItemId)
      void act('queue.remove', { itemId: c.queueItemId }, `${label} moved back to Todo`).catch(() => {});
    else
      void act('queue.saveForLater', { itemId: c.queueItemId }, `${label} moved back to Todo`).catch(
        () => {},
      );
  };

  // Drag and drop.
  const [drag, setDrag] = useState<WorkCard | null>(null);
  const [over, setOver] = useState<{ col: WorkColumn; index: number } | null>(null);
  const canDrop = (col: WorkColumn, c: WorkCard) =>
    col === 'next' || (col === 'todo' && c.column === 'next') || (col === 'progress' && !c.spaceId);
  const drop = (col: WorkColumn, index: number) => {
    const c = drag;
    setDrag(null);
    setOver(null);
    if (!c || !canDrop(col, c)) return;
    if (col === 'progress') return startNow(c);
    if (col === 'todo') return backToTodo(c);
    if (c.column === 'next') {
      const from = c.position ?? 0;
      const to = index > from ? index - 1 : index;
      if (to !== from)
        void act('queue.move', { itemId: c.queueItemId, toIndex: to }, 'Queue order updated').catch(() => {});
      return;
    }
    void queueWithDefaults(c, index).catch(() => {});
  };

  // Keyboard: arrows move between cards, ⌥↑/⌥↓ reorder the queue, letters act on the focused card.
  const focusCard = (col: number, row: number) => {
    const column = boardRef.current?.querySelectorAll<HTMLElement>('[data-col]')[col];
    const list = column?.querySelectorAll<HTMLElement>('[data-card]');
    if (!list?.length) return false;
    list[Math.max(0, Math.min(row, list.length - 1))]!.focus();
    return true;
  };
  const onCardKey = (e: KeyboardEvent<HTMLElement>, c: WorkCard, col: number, row: number) => {
    if (e.target !== e.currentTarget) return;
    const key = e.key.toLowerCase();
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && c.column === 'next' && c.queueItemId) {
      e.preventDefault();
      const to = Math.max(0, (c.position ?? 0) + (e.key === 'ArrowUp' ? -1 : 1));
      void act('queue.move', { itemId: c.queueItemId, toIndex: to }).then(() =>
        requestAnimationFrame(() => focusCard(col, to)),
      );
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      focusCard(col, row + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.key === 'ArrowRight' ? 1 : -1;
      for (let i = col + step; i >= 0 && i < COLUMNS.length; i += step) if (focusCard(i, row)) break;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (c.spaceId && !c.cameBack) go({ space: c.spaceId });
      else addToQueue(c);
    } else if (key === 's' && !c.spaceId) startNow(c);
    else if (key === 'u' && c.column === 'todo' && !c.spaceId) addToQueue(c);
    else if (key === 'd' && !c.spaceId) addToQueue(c, 'deps');
    else if (key === 'i' && !c.spaceId) addToQueue(c, 'instructions');
    else if (key === 'm' && c.suggestion) setConfirm(c);
    else if ((e.key === 'Backspace' || e.key === 'Delete') && c.column === 'next') backToTodo(c);
    else if (key === 'o' && c.url) window.open(c.url, '_blank', 'noopener');
  };
  const onBoardKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const typing = (e.target as HTMLElement).closest('input, textarea');
    if (typing) return;
    if (e.key === '/') {
      e.preventDefault();
      search.current?.focus();
    } else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      void refresh();
    }
  };

  const paused = useGovernor((g) => g.status.slots.queuePaused);
  return (
    <div onKeyDown={onBoardKey} style={{ display: 'contents' }}>
      <TopBar
        title="Work"
        sub="Your queue: briefs you write and items assigned to you"
        actions={
          <>
            <TravelPill area="work" />
            {(board?.sources ?? []).map((s, i) => (
              <span
                key={s.provider}
                className={clsx(w.age, s.error && w.ageErr)}
                title={s.error ?? undefined}
              >
                <ProviderIcon provider={s.provider} size="sm" name={s.displayName} />
                {s.error
                  ? `${s.displayName} failed, showing ${ago(s.syncedAt)}`
                  : s.sameAs
                    ? `same items as ${board?.sources.find((x) => x.provider === s.sameAs)?.displayName ?? s.sameAs}, shown once`
                    : i === 0
                      ? `synced ${ago(s.syncedAt)}`
                      : ago(s.syncedAt)}
              </span>
            ))}
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw />}
              loading={refreshing}
              onClick={() => void refresh()}
              title="Fetch from every tracker now (R)"
            >
              Refresh
            </Button>
            <BarSep />
            <Button size="sm" icon={<Ticket />} onClick={() => openDialog({ kind: 'createTicket' })}>
              Create ticket
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus />}
              onClick={() => openDialog({ kind: 'queue', mode: 'brief' })}
            >
              Add to queue
            </Button>
          </>
        }
      />
      <div className={w.wbar}>
        <div className={w.hctl}>
          <Segmented
            label="Show items from"
            value={provider}
            onChange={setProvider}
            options={[
              {
                value: 'all',
                label: (
                  <>
                    All <span className={w.segn}>{total}</span>
                  </>
                ),
              },
              ...providers.map((p) => ({
                value: p,
                label: (
                  <>
                    <ProviderIcon provider={p} size="sm" />
                    {lookOf(p, board?.sources.find((s) => s.provider === p)?.displayName).name}{' '}
                    <span className={w.segn}>{counts[p] ?? 0}</span>
                  </>
                ),
              })),
              {
                value: 'none',
                label: (
                  <>
                    Brief <span className={w.segn}>{counts.none ?? 0}</span>
                  </>
                ),
              },
            ]}
          />
          <Menu
            trigger={
              <button type="button" className={w.sel} aria-label="Filter by project">
                {project ? <ProjectAvatar project={project} size={18} /> : null}
                {project ? project.name : 'All projects'}
                <ChevronDown />
              </button>
            }
            width={300}
            items={[
              {
                label: 'All projects',
                icon: <LayoutGrid />,
                current: projectId === 'all',
                onSelect: () => setProjectId('all'),
              },
              ...projects.map((p) => ({
                label: p.name,
                description: p.sub,
                icon: <ProjectAvatar project={p} size={18} />,
                current: projectId === p.id,
                onSelect: () => setProjectId(p.id),
              })),
            ]}
          />
          <label className={w.search}>
            <Search aria-hidden="true" />
            <input
              ref={search}
              type="search"
              placeholder="Filter by title or key"
              aria-label="Filter by title or key"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Start by ID: type a key and press Enter to jump to its card.
                if (e.key !== 'Enter') return;
                const hit = cards.find((c) => c.key?.toLowerCase() === query.trim().toLowerCase());
                const el =
                  hit && boardRef.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(hit.id)}"]`);
                el?.focus();
              }}
            />
          </label>
          <Tooltip content="Connect or manage trackers in Settings › Connections">
            <Button
              variant="ghost"
              size="sm"
              icon={<Plug />}
              aria-label="Sources"
              onClick={() => {
                useUi.getState().setSettingsSection('connections');
                go({ view: 'settings' });
              }}
            >
              <span className={w.btnText}>Sources</span>
            </Button>
          </Tooltip>
        </div>
        <SlotsControl />
      </div>
      {error ? (
        <div className={w.error} role="alert">
          {error}
        </div>
      ) : null}
      {board?.notice ? <NoticeBar notice={board.notice} /> : null}
      <div className={w.board} ref={boardRef} data-testid="work-board">
        {COLUMNS.map((col, ci) => {
          const list = cards.filter((c) => c.column === col.id);
          const isOver = over?.col === col.id;
          const blocked = drag && !canDrop(col.id, drag) && isOver;
          return (
            <section
              key={col.id}
              className={clsx(w.col, isOver && !blocked && w.over, blocked && w.nodrop)}
              aria-label={col.title}
              data-col={col.id}
              onDragOver={(e) => {
                if (!drag) return;
                if (!canDrop(col.id, drag)) return setOver({ col: col.id, index: 0 });
                e.preventDefault();
                // The index counts the dragged card too: the drop line sits before that row, and
                // the drop shifts it by one when the card moves down its own column.
                const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-card]')];
                const index = items.findIndex((el) => {
                  const r = el.getBoundingClientRect();
                  return e.clientY < r.top + r.height / 2;
                });
                setOver({ col: col.id, index: index < 0 ? items.length : index });
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                drop(col.id, over?.col === col.id ? over.index : list.length);
              }}
            >
              <div className={w.colHead}>
                <span className={w.cdot} style={{ '--tone': col.tone } as CSSProperties} aria-hidden="true" />
                <h2>{col.title}</h2>
                <span className={w.count}>{list.length}</span>
              </div>
              <div className={w.hint}>{HINTS[col.id](paused)}</div>
              <div className={w.colBody}>
                {list.map((c, ri) => (
                  <div key={c.id} style={{ display: 'contents' }}>
                    {isOver && !blocked && col.id === 'next' && over.index === ri ? (
                      <div className={w.dropline} />
                    ) : null}
                    <Card
                      card={c}
                      paused={paused}
                      dragging={drag?.id === c.id}
                      onDragStart={() => setDrag(c)}
                      onDragEnd={() => {
                        setDrag(null);
                        setOver(null);
                      }}
                      onKeyDown={(e) => onCardKey(e, c, ci, ri)}
                      onOpen={() => (c.spaceId ? go({ space: c.spaceId }) : addToQueue(c))}
                      onQueue={() => addToQueue(c)}
                      onStart={() => startNow(c)}
                      onRound={() =>
                        void act(
                          'work.startIteration',
                          { workItemId: c.workItemId },
                          `Iteration ${(c.iteration ?? 1) + 1} started`,
                        )
                          .then(() => c.spaceId && go({ space: c.spaceId }))
                          .catch(() => {})
                      }
                      onMove={() => setConfirm(c)}
                    />
                  </div>
                ))}
                {isOver && !blocked && col.id === 'next' && over.index >= list.length && list.length ? (
                  <div className={w.dropline} />
                ) : null}
                {list.length ? null : (
                  <div className={w.empty}>
                    {col.id === 'next' ? 'Drag items here to queue them' : 'Nothing here'}
                  </div>
                )}
                {col.id === 'next' ? <Scheduled projectId={projectId === 'all' ? null : projectId} /> : null}
              </div>
            </section>
          );
        })}
      </div>
      {confirm?.suggestion ? (
        <Dialog
          open
          onOpenChange={(o) => (o ? undefined : setConfirm(null))}
          title={`Move ${confirm.key} to ${confirm.suggestion.name}?`}
          description={`${confirm.suggestion.reason}. ${lookOf(confirm.provider ?? '').name} shows it as ${confirm.status} now. Strukt reads it back to check the move took.`}
          footer={
            <>
              <Button onClick={() => setConfirm(null)}>Keep {confirm.status}</Button>
              <Button
                variant="primary"
                onClick={() => {
                  const c = confirm;
                  setConfirm(null);
                  void act(
                    'work.moveStatus',
                    { workItemId: c.workItemId, statusId: c.suggestion!.statusId },
                    `${c.key} moved to ${c.suggestion!.name} in ${lookOf(c.provider ?? '').name}`,
                  ).catch(() => {});
                }}
              >
                Move to {confirm.suggestion.name}
              </Button>
            </>
          }
        />
      ) : null}
      {toast ? (
        <div className={w.toast} role="status">
          <Check aria-hidden="true" />
          {toast}
        </div>
      ) : null}
    </div>
  );
}

/** The Work header's slots button; it opens the governor's Capacity popover (Run at once). */
function SlotsControl() {
  const status = useGovernor((g) => g.status);
  const { slots } = status;
  const paused = slots.queuePaused;
  return (
    <Popover
      label="Run at once"
      align="end"
      trigger={
        <button type="button" className={clsx(w.capbtn, paused && w.paused)} aria-label="Run at once">
          <span className={w.qstate}>
            <i aria-hidden="true" />
            {paused ? 'Queue paused' : 'Queue running'}
          </span>
          <span className={w.slotdots} aria-hidden="true">
            {Array.from({ length: slots.capacity }, (_, i) => (
              <i key={i} className={i < slots.used ? w.on : undefined} />
            ))}
          </span>
          <span className={w.captxt}>
            {slots.used} of {slots.capacity} slots in use,{' '}
            {slots.mode === 'auto' ? 'sized by memory' : 'fixed'}
          </span>
          <ChevronDown />
        </button>
      }
    >
      <Capacity status={status} />
    </Popover>
  );
}

function Card({
  card: c,
  paused,
  dragging,
  onDragStart,
  onDragEnd,
  onKeyDown,
  onOpen,
  onQueue,
  onStart,
  onRound,
  onMove,
}: {
  card: WorkCard;
  paused: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  onOpen: () => void;
  onQueue: () => void;
  onStart: () => void;
  onRound: () => void;
  onMove: () => void;
}) {
  const project = useWorkspace((s) => s.projects.find((p) => p.id === c.projectId));
  // In review: the PR's own word once the engine polled it (Draft PR, PR approved, Changes requested).
  const prState = useWorkspace((s) => {
    const space = c.spaceStatus === 'in_review' ? s.spaces.find((x) => x.id === c.spaceId) : undefined;
    return space ? reviewStateOf(space) : null;
  });
  const draggable = !c.spaceId && (c.column === 'todo' || c.column === 'next');
  const next = c.column === 'next';
  const label = c.key ?? 'Brief';
  const word = prState ? STATE_WORD[prState] : c.spaceStatus ? (SPACE_WORD[c.spaceStatus] ?? c.status) : null;
  const tone = prState
    ? PR_TONE[STATE_TONE_OF[prState]]
    : c.spaceStatus
      ? SPACE_TONE[c.spaceStatus]
      : undefined;
  // The tracker's own word for the item, shown only in its tracker chip.
  const trackerWord = c.spaceStatus && !c.cameBack && c.provider && c.status !== word ? c.status : null;
  const status =
    c.spaceStatus && !c.cameBack ? (
      <span
        className={w.pill}
        style={
          {
            '--tone': tone?.[0] ?? 'var(--fg-lo)',
            '--tone-tx': tone?.[1] ?? 'var(--fg-lo)',
          } as CSSProperties
        }
      >
        <i aria-hidden="true" />
        {word}
      </span>
    ) : (
      <span className={w.wst}>
        {next
          ? c.waitingOn.length
            ? 'waits'
            : c.position === 0
              ? paused
                ? 'paused'
                : 'starts next'
              : `#${(c.position ?? 0) + 1}`
          : c.status === label
            ? null
            : c.status}
      </span>
    );
  return (
    <article
      className={clsx(
        w.wi,
        draggable && w.drag,
        dragging && w.dragging,
        c.column === 'done' && w.compact,
        c.spaceId && w.link,
      )}
      tabIndex={0}
      data-card={c.id}
      aria-label={`${label}: ${c.title}`}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', c.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        if (c.spaceId && !c.cameBack) onOpen();
      }}
    >
      <div className={w.r1}>
        {next ? <span className={w.qn}>{(c.position ?? 0) + 1}</span> : null}
        <ProviderIcon provider={c.provider} />
        <span className={w.key}>{label}</span>
        {c.cameBack ? <span className={w.back}>came back</span> : null}
        {status}
      </div>
      <h3>{c.title}</h3>
      {c.column === 'done' ? null : (
        <div className={w.r2}>
          {project ? (
            <>
              <ProjectAvatar project={project} size={18} />
              <span className={w.pname} title={project.name}>
                {project.name}
              </span>
            </>
          ) : c.workItemId ? (
            <span>No project yet</span>
          ) : null}
          {c.priority ? (
            <span
              className={clsx(w.chip, PRIORITY_CHIP[c.priority.level])}
              title={`Priority in ${lookOf(c.provider ?? '').name}`}
            >
              {c.priority.name}
            </span>
          ) : null}
          {c.estimate ? (
            <span
              className={clsx(w.chip, w.chipEst)}
              title={`Estimate ${c.estimate}${c.estimate >= 5 ? ', takes 2 slots' : ''}`}
            >
              est {c.estimate}
              {c.estimate >= 5 ? ', 2 slots' : ''}
            </span>
          ) : null}
          {trackerWord ? (
            <span className={w.chip} title={`Status in ${lookOf(c.provider ?? '').name}`}>
              {trackerWord}
            </span>
          ) : null}
          {c.triggerId ? (
            <span
              className={clsx(w.chip, w.chipQuiet, w.chipMark)}
              title="A scheduled brief added it"
              role="img"
              aria-label="Scheduled"
            >
              <CalendarClock aria-hidden="true" className={w.chipIcon} />
            </span>
          ) : null}
          {c.runMode === 'fast' ? <span className={clsx(w.chip, w.chipFast)}>⚡ Fast</span> : null}
          {c.waitingOn.map((d) => (
            <span key={d.ref} className={clsx(w.chip, w.chipDep)} title={`After ${d.label}`}>
              ↳ after {d.label}
            </span>
          ))}
          {c.iteration && (c.iteration > 1 || c.cameBack) ? (
            <span className={w.chip}>iteration {c.iteration}</span>
          ) : null}
        </div>
      )}
      {c.suggestion ? (
        <div className={w.suggest}>
          <span>
            Move to <b>{c.suggestion.name}</b> in {lookOf(c.provider ?? '').name}?
          </span>
          <Button size="sm" onClick={onMove}>
            Move
          </Button>
        </div>
      ) : null}
      {c.cameBack ? (
        <div className={w.acts}>
          <Button size="sm" variant="primary" icon={<Play />} onClick={onRound}>
            Start iteration {(c.iteration ?? 1) + 1}
          </Button>
        </div>
      ) : c.column === 'todo' && !c.spaceId ? (
        <div className={w.acts}>
          <Button size="sm" icon={<Plus />} onClick={onQueue}>
            Queued
          </Button>
          <Button size="sm" variant="ghost" onClick={onStart}>
            Start now
          </Button>
        </div>
      ) : next ? (
        <div className={w.acts}>
          <Button size="sm" variant="ghost" onClick={onQueue}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon={<Play />} onClick={onStart}>
            Start now
          </Button>
        </div>
      ) : null}
    </article>
  );
}
