// The Strukt board: the engine at full size in Orca's editor area, in Strukt's look and with the
// same tabs as the sidebar panel (Now, Spaces, Queued, Memory) plus Workflows and phases. The
// sidebar opens it on the matching tab. It reads one `board.view` and follows `engine.changed`.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Pause, Play } from 'lucide-react';
import {
  Button,
  Count,
  Panel,
  PanelRow,
  Pill,
  QueueNumber,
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
import type { BoardTab, BoardView, SpaceAction } from '../protocol';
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
import { Workflows } from './Workflows';
import { HomeSetup } from '../ui/home';
import { TodayTab } from '../ui/today';
import '../ui/frame.css';

const TABS: BoardTab[] = ['today', 'now', 'spaces', 'queue', 'workflows', 'memory'];

function Board() {
  const [view, setView] = useState<BoardView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTabState] = useState<BoardTab>('now');
  const seenTabAt = useRef(-1);
  /** A tab you pick here is remembered, so the board opens on it next time. */
  const setTab = (t: BoardTab) => {
    setTabState(t);
    void orca.plugin.request('board.setTab', { tab: t }).catch(() => undefined);
  };
  const [note, setNote] = useState<string | null>(null);
  const [focusProject, setFocusProject] = useState<{ id: string | null; name: string | null }>({
    id: null,
    name: null,
  });

  const load = async () => {
    try {
      const v = await orca.plugin.request('board.view');
      setView(v);
      // Follow a tab asked for since the last one this board saw.
      if (TABS.includes(v.tab) && v.tabAt !== seenTabAt.current) {
        seenTabAt.current = v.tabAt;
        setTab(v.tab);
      }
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
        }, 400);
      }),
      // The sidebar asked for a tab while the board was already open.
      orca.plugin.on('board.tab', (p) => TABS.includes(p.tab) && setTabState(p.tab)),
    ];
    // A custom editor takes its document even when it doesn't use it: after the first load, so
    // Orca shows the tab once it has something to show.
    void load().finally(() => void orca.document?.session().catch(() => undefined));
    void orca.plugin.request('space.current').then(async (r) => {
      if (!r.space?.projectId) return;
      const w = await orca.plugin.request('space.workflows', { projectId: r.space.projectId });
      setFocusProject({ id: r.space.projectId, name: w.projectName });
    });
    return () => subs.forEach((s) => s.dispose());
  }, []);

  // A tab opened here or from the sidebar starts at its top.
  useEffect(() => {
    window.scrollTo({ top: 0 });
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

  if (!view || !model)
    return (
      <div className="sk-board">
        <Head
          title="Strukt"
          sub={error ? `Couldn’t reach the Strukt plugin (${error}). Trying again.` : 'Loading'}
        />
      </div>
    );
  const m = view.memory;
  const lvl = LEVEL[m.level];
  const levelTone: Tone = lvl.tone === 'ok' ? 'green' : lvl.tone === 'warn' ? 'yellow' : 'red';

  return (
    <div className="sk-board">
      <header className="sk-board-head">
        <Head
          title="Strukt"
          sub={line(
            model.todo.length ? `${model.todo.length} need you` : 'Nothing needs you',
            `${model.working.length + model.othersWorking.length} working`,
            `${model.queued} queued`,
            view.features.memory ? `memory ${lvl.text.toLowerCase()}` : null,
          )}
          right={
            view.features.queue ? (
              <Tooltip
                content={
                  view.paused
                    ? 'The queue starts work again when a slot frees'
                    : 'Nothing new starts until you run it again. Running workspaces keep going'
                }
              >
                <Button
                  size="sm"
                  icon={view.paused ? <Play size={14} /> : <Pause size={14} />}
                  onClick={() =>
                    void orca.plugin.request('queue.setPaused', { paused: !view.paused }).then(load)
                  }
                >
                  {view.paused ? 'Run the queue' : 'Pause the queue'}
                </Button>
              </Tooltip>
            ) : null
          }
        />
        <div className="sk-board-tabs">
          <Segmented<BoardTab>
            label="Board"
            kind="tabs"
            value={tab}
            onChange={setTab}
            options={[
              ...(view.features.today ? [{ value: 'today' as const, label: 'Today' }] : []),
              {
                value: 'now',
                label: (
                  <span className="sk-tab">
                    Now
                    <Count value={model.todo.length} tone="yellow" size="sm" />
                  </span>
                ),
              },
              {
                value: 'spaces',
                label: (
                  <span className="sk-tab">
                    Workspaces
                    <Count value={view.spaces.length + view.unfollowed.length} soft size="sm" />
                  </span>
                ),
              },
              {
                value: 'queue',
                label: (
                  <span className="sk-tab">
                    Queued
                    <Count value={model.queued} soft size="sm" />
                  </span>
                ),
              },
              { value: 'workflows', label: 'Workflows and phases' },
              {
                value: 'memory',
                label: (
                  <span className="sk-tab">
                    Memory and slots<Pill tone={levelTone}>{pct(m.free)}</Pill>
                  </span>
                ),
              },
            ]}
          />
        </div>
      </header>

      {note ? <p className="sk-note">{note}</p> : null}

      {tab === 'today' ? (
        view.features.today ? (
          <TodayTab />
        ) : (
          <p className="sk-note">Today is off. Turn it on in Settings, Plugins, Strukt.</p>
        )
      ) : null}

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
              onClick={() => setTab('spaces')}
            />
            <Vital
              value={model.idle.length}
              label="idle"
              lead={<span className="sk-dot muted" />}
              onClick={() => setTab('spaces')}
            />
            <Vital
              value={model.queued}
              label={view.paused ? 'queued, paused' : view.heldBy ? 'queued, held' : 'queued'}
              onClick={() => setTab('queue')}
              title={view.heldBy ?? undefined}
            />
            <Vital
              value={`${m.slots.used} of ${m.slots.capacity}`}
              label="work slots"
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
          <div className="sk-cols">
            <Panel title="Needs you" count={model.todo.length || undefined} rows>
              {model.todo.length ? (
                <PanelRow>
                  <div className="sk-grow">
                    <div className="sk-cards">
                      {model.todo.map((r, i) => (
                        <WaitingCard
                          key={r.s?.workspaceId ?? r.need?.id ?? i}
                          s={r.s}
                          state={r.state}
                          need={r.need}
                          project={model.projectOf(r.s)}
                          onAct={(a) => r.s && void act(r.s.workspaceId, a)}
                          onOpen={() => open(r.s?.workspaceId ?? r.need?.workspaceId ?? '')}
                          onAnswer={(text) =>
                            r.need &&
                            void orca.plugin
                              .request('space.answer', { id: r.need.id, answer: text })
                              .then(load)
                          }
                        />
                      ))}
                    </div>
                  </div>
                </PanelRow>
              ) : (
                <PanelRow>
                  <span className="sk-note">Nothing waits on you.</span>
                </PanelRow>
              )}
            </Panel>
            <div className="sk-stack">
              <Panel
                title="Working"
                count={model.working.length + model.othersWorking.length || undefined}
                rows
              >
                {model.othersWorking.map((w) => (
                  <PanelRow key={w.workspaceId}>
                    <RowText
                      title={
                        <button className="sk-link" onClick={() => open(w.workspaceId)}>
                          {w.title}
                        </button>
                      }
                      meta={line(model.projectName.get(w.projectId ?? '') ?? '', 'not followed, no phases')}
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
                          meta={line(model.projectOf(r.s), r.s.branch)}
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
              <Panel
                title="Queued"
                count={model.queued || undefined}
                rows
                right={
                  <Button size="sm" variant="ghost" onClick={() => setTab('queue')}>
                    The whole queue
                  </Button>
                }
                foot={
                  <span className="sk-note">
                    {view.paused
                      ? 'Paused. Nothing new starts.'
                      : view.heldBy
                        ? `Waits: ${view.heldBy}`
                        : 'The next brief starts when a work slot is free.'}
                  </span>
                }
              >
                {view.queue
                  .filter((q) => q.status !== 'started')
                  .slice(0, 5)
                  .map((r, i) => (
                    <PanelRow key={r.id}>
                      <QueueNumber n={i + 1} />
                      <RowText
                        title={r.title}
                        meta={line(r.projectName, r.runMode === 'fast' ? 'Fast' : null)}
                      />
                    </PanelRow>
                  ))}
                {!model.queued ? (
                  <PanelRow>
                    <span className="sk-note">Nothing queued.</span>
                  </PanelRow>
                ) : null}
              </Panel>
            </div>
          </div>
          <HomeSetup />
        </div>
      ) : null}

      {tab === 'spaces' ? (
        <div className="sk-cols" id="spaces-panel">
          <div className="sk-stack">
            <WorkspacesList
              model={model}
              wide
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
          </div>
          <div className="sk-side">
            <PhasesSource
              projectId={focusProject.id}
              projectName={focusProject.name}
              onDefine={() => setTab('workflows')}
            />
          </div>
        </div>
      ) : null}

      {tab === 'queue' ? (
        view.features.queue ? (
          <QueueTab view={view} reload={load} wide />
        ) : (
          <p className="sk-note">The queue is off. Turn it on in Settings, Plugins, Strukt.</p>
        )
      ) : null}

      {tab === 'workflows' ? <Workflows /> : null}

      {tab === 'memory' ? (
        view.features.memory ? (
          <Panel>
            <MemoryDetail m={m} history={view.history} />
          </Panel>
        ) : (
          <p className="sk-note">The memory governor is off. Turn it on in Settings, Plugins, Strukt.</p>
        )
      ) : null}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Board />);
