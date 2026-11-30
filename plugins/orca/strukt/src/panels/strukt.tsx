// The Strukt panel: the engine in one sidebar panel, in Strukt's own look (its UI kit: vitals,
// Inbox cards, panels with rows, phase ticks, pills). Now: what waits on you and what's working.
// Spaces: every space by project, and where its phases come from. Queued: the queue and a new
// brief. Memory: how much runs at once, and memory. The expand button opens the board on the
// same tab.
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Maximize2 } from 'lucide-react';
import {
  Button,
  Count,
  IconButton,
  Panel,
  PanelRow,
  RowText,
  Segmented,
  SlotPips,
  Tooltip,
  Vital,
  Vitals,
  type Tone,
} from '@strukt/ui-kit';
import '@strukt/ui-kit/tokens.css';
import { Head } from '@strukt/orca-shared/Head';
import '@strukt/orca-shared/frame.css';
import type { BoardTab, BoardView, SpaceAction, TodayTabView } from '../protocol';
import { LEVEL, MemoryDetail, Spark, orca, pct, syncTheme } from '../ui/kit';
import {
  PhasesSource,
  QueueTab,
  SpacePhases,
  WaitingCard,
  WorkspacesList,
  buildModel,
  line,
} from '../ui/parts';
import '../ui/frame.css';

type Tab = 'now' | 'spaces' | 'queue' | 'memory';
/** The board tab each of the panel's tabs opens. */
const BOARD: Record<Tab, BoardTab> = { now: 'now', spaces: 'spaces', queue: 'queue', memory: 'memory' };

// ---------------------------------------------------------------------------------- the panel

/** Today in the sidebar: the headline and the next meeting, with the full tab one click away. */
function TodaySection({ open }: { open: () => void }) {
  const [v, setV] = useState<TodayTabView | null>(null);
  useEffect(() => {
    const read = () =>
      void orca.plugin
        .request('today.view')
        .then(setV)
        .catch(() => setV(null));
    read();
    const sub = orca.plugin.on('engine.changed', read);
    return () => sub.dispose();
  }, []);
  if (!v) return null;
  const next = v.meetings.find((m) => !m.declined && !m.allDay && m.end > Date.now());
  return (
    <Panel
      title="Today"
      rows
      right={
        <Button size="sm" variant="ghost" onClick={open}>
          Open Today
        </Button>
      }
    >
      <PanelRow>
        <RowText
          title={v.headline}
          meta={next ? `Next: ${next.title} at ${next.time}` : 'No more meetings today'}
        />
      </PanelRow>
    </Panel>
  );
}

function StruktPanel() {
  const [view, setView] = useState<BoardView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focusProject, setFocusProject] = useState<{ id: string | null; name: string | null }>({
    id: null,
    name: null,
  });
  const [tab, setTab] = useState<Tab>(() => {
    try {
      return (localStorage.getItem('strukt.tab') as Tab) || 'now';
    } catch {
      return 'now';
    }
  });
  const [note, setNote] = useState<string | null>(null);

  const load = async () => {
    try {
      setView(await orca.plugin.request('board.view'));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setTimeout(() => void load(), 2000);
    }
  };
  useEffect(() => {
    syncTheme();
    let wait: ReturnType<typeof setTimeout> | null = null;
    const subs = [
      orca.on('theme', syncTheme),
      orca.plugin.on('engine.changed', () => {
        if (wait) return;
        wait = setTimeout(() => {
          wait = null;
          void load();
        }, 800);
      }),
    ];
    void load();
    void orca.plugin.request('space.workflows', { projectId: null }).catch(() => null);
    void orca.plugin.request('space.current').then(async (r) => {
      if (!r.space?.projectId) return;
      const w = await orca.plugin.request('space.workflows', { projectId: r.space.projectId });
      setFocusProject({ id: r.space.projectId, name: w.projectName });
    });
    return () => subs.forEach((s) => s.dispose());
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem('strukt.tab', tab);
    } catch {
      // A private window: the tab isn't remembered.
    }
  }, [tab]);

  const model = useMemo(() => (view ? buildModel(view) : null), [view]);

  const open = (workspaceId: string) => void orca.plugin.request('board.focus', { workspaceId });
  const act = async (workspaceId: string, action: SpaceAction) => {
    const r = await orca.plugin
      .request('space.action', { workspaceId, action })
      .catch((e: Error) => ({ ok: true as const, message: e.message }));
    setNote(r.message === 'Done.' ? null : r.message);
    await load();
  };
  const projectOf = model?.projectOf ?? (() => '');
  const board = (t: BoardTab) => void orca.plugin.request('board.open', { tab: t });
  /** A panel's way to the same list on the board. */
  const toBoard = (t: BoardTab, what: string) => (
    <Tooltip content={`Open ${what} on the board`}>
      <IconButton
        size="sm"
        label={`Open ${what} on the board`}
        icon={<Maximize2 size={13} />}
        onClick={() => board(t)}
      />
    </Tooltip>
  );

  const right = (
    <Tooltip content="Open this on the board" shortcut="⌘⌥B">
      <IconButton
        size="sm"
        label="Open this on the board"
        icon={<Maximize2 size={14} />}
        onClick={() => board(BOARD[tab])}
      />
    </Tooltip>
  );
  if (!view || !model)
    return (
      <div className="sk">
        <Head title="Strukt" right={right} />
        <p className="sk-note">
          {error ? `Couldn’t reach the Strukt plugin (${error}). Trying again.` : 'Loading'}
        </p>
      </div>
    );
  const m = view.memory;
  const lvl = LEVEL[m.level];
  const levelTone: Tone = lvl.tone === 'ok' ? 'green' : lvl.tone === 'warn' ? 'yellow' : 'red';

  return (
    <div className="sk">
      <Head
        title="Strukt"
        sub={
          model.todo.length
            ? `${model.todo.length} need you`
            : model.working.length
              ? `${model.working.length} working`
              : 'All quiet'
        }
        right={right}
      />
      <div className="sk-tabs">
        <Segmented<Tab>
          label="Strukt"
          kind="tabs"
          value={tab}
          onChange={setTab}
          options={[
            {
              value: 'now',
              label: (
                <span className="sk-tab">
                  Now
                  <Count value={model.todo.length} tone="yellow" size="sm" />
                </span>
              ),
            },
            { value: 'spaces', label: 'Workspaces' },
            {
              value: 'queue',
              label: (
                <span className="sk-tab">
                  Queued
                  <Count value={model.queued} soft size="sm" />
                </span>
              ),
            },
            { value: 'memory', label: 'Memory' },
          ]}
        />
      </div>
      {note ? <p className="sk-note">{note}</p> : null}

      {tab === 'now' ? (
        <div className="sk-stack" id="now-panel">
          <Vitals label="Strukt now">
            <Vital
              value={model.todo.length}
              label="need you"
              lead={<span className={`sk-dot ${model.todo.length ? 'yellow' : 'muted'}`} />}
            />
            <Vital
              value={model.working.length + model.othersWorking.length}
              label="working"
              lead={<span className="sk-dot blue" />}
            />
            <Vital
              value={model.queued}
              label="queued"
              onClick={() => setTab('queue')}
              title={view.paused ? 'Paused' : (view.heldBy ?? 'Can start')}
            />
            <Vital
              value={`${m.slots.used}/${m.slots.capacity}`}
              label="slots"
              trail={
                <SlotPips capacity={m.slots.capacity} used={m.slots.used} variant="dots" label="Work slots" />
              }
              onClick={() => setTab('memory')}
            />
            {view.features.memory ? (
              <Vital
                value={pct(m.free)}
                label={`free, ${lvl.text.toLowerCase()}`}
                trail={
                  <span className={`sk-spark ${levelTone}`}>
                    <Spark values={view.history.map((h) => h.free)} />
                  </span>
                }
                onClick={() => setTab('memory')}
                title={lvl.help}
              />
            ) : null}
          </Vitals>

          {view.features.today ? <TodaySection open={() => board('today')} /> : null}

          <Panel
            title="Needs you"
            count={model.todo.length || undefined}
            rows
            right={toBoard('now', 'what needs you')}
          >
            {model.todo.length ? (
              <PanelRow>
                <div className="sk-stack tight sk-grow">
                  {model.todo.map((r, i) => (
                    <WaitingCard
                      key={r.s?.workspaceId ?? r.need?.id ?? i}
                      s={r.s}
                      state={r.state}
                      need={r.need}
                      project={projectOf(r.s)}
                      onAct={(a) => r.s && void act(r.s.workspaceId, a)}
                      onOpen={() => open(r.s?.workspaceId ?? r.need?.workspaceId ?? '')}
                      onAnswer={(text) =>
                        r.need &&
                        void orca.plugin.request('space.answer', { id: r.need.id, answer: text }).then(load)
                      }
                    />
                  ))}
                </div>
              </PanelRow>
            ) : (
              <PanelRow>
                <span className="sk-note">Nothing waits on you.</span>
              </PanelRow>
            )}
          </Panel>

          <Panel
            title="Working"
            count={model.working.length + model.othersWorking.length || undefined}
            rows
            right={toBoard('spaces', 'every workspace')}
          >
            {model.othersWorking.map((w) => (
              <PanelRow key={w.workspaceId}>
                <RowText
                  title={
                    <button className="sk-link" onClick={() => open(w.workspaceId)}>
                      {w.title}
                    </button>
                  }
                  meta={line(model.projectName.get(w.projectId ?? '') ?? '', 'not followed')}
                />
              </PanelRow>
            ))}
            {model.working.length ? (
              model.working.map((r) => (
                <PanelRow key={r.s.workspaceId}>
                  <div className="sk-grow">
                    <RowText
                      title={
                        <button className="sk-link" onClick={() => open(r.s.workspaceId)}>
                          {r.s.title}
                        </button>
                      }
                      meta={line(projectOf(r.s), r.s.branch)}
                    />
                    <SpacePhases s={r.s} state={r.state} big />
                  </div>
                </PanelRow>
              ))
            ) : model.othersWorking.length ? null : (
              <PanelRow>
                <span className="sk-note">No agent is working.</span>
              </PanelRow>
            )}
          </Panel>
        </div>
      ) : null}

      {tab === 'spaces' ? (
        <div className="sk-stack" id="spaces-panel">
          <WorkspacesList
            model={model}
            open={open}
            act={(id, a) => void act(id, a)}
            reload={() => void load()}
            onNote={setNote}
          />
          {!model.projects.length ? (
            <div className="sk-empty">
              <b>No workspaces yet</b>
              Add a project to Orca, or start a brief from the queue.
            </div>
          ) : null}
          <PhasesSource projectId={focusProject.id} projectName={focusProject.name} />
        </div>
      ) : null}

      {tab === 'queue' ? (
        view.features.queue ? (
          <QueueTab view={view} reload={load} />
        ) : (
          <p className="sk-note">The queue is off. Turn it on in Settings, Plugins, Strukt.</p>
        )
      ) : null}

      {tab === 'memory' ? (
        view.features.memory ? (
          <MemoryDetail m={m} history={view.history} compact />
        ) : (
          <p className="sk-note">The memory governor is off. Turn it on in Settings, Plugins, Strukt.</p>
        )
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StruktPanel />);
