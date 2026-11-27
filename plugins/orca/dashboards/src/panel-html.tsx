// Dashboards, in the sidebar, in Strukt's look: every project's dashboards with how fresh they
// are, the project's connections, and a new dashboard that opens in its tab to build.
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronDown, ChevronRight, LayoutDashboard, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import {
  Button,
  IconButton,
  Input,
  Panel,
  PanelRow,
  Pill,
  RowText,
  Textarea,
  Tooltip,
  type Tone,
} from '@strukt/ui-kit';
import '@strukt/ui-kit/tokens.css';
import { Head } from '@strukt/orca-shared/Head';
import { orca, syncTheme } from '@strukt/orca-shared/orca';
import '@strukt/orca-shared/frame.css';
import { isReady, notReadyReason } from './protocol';
import type { AiSessionView, ConnectionView, DashboardEntry } from './protocol';

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'Updated just now' : m < 60 ? `Updated ${m} min ago` : `Updated ${Math.round(m / 60)} h ago`;
};

function status(d: DashboardEntry): { text: string; tone: Tone; meta: string } {
  if (!d.valid)
    return { text: 'Needs a fix', tone: 'red', meta: d.problem ?? 'The file isn’t a dashboard yet' };
  if (d.waiting)
    return {
      text: 'Waits on you',
      tone: 'yellow',
      meta: `${d.waiting} call${d.waiting > 1 ? 's wait' : ' waits'} for you to allow ${d.waiting > 1 ? 'them' : 'it'}`,
    };
  if (!d.sources) return { text: 'Empty', tone: 'muted', meta: 'No widgets yet. Open it to build' };
  if (!d.updatedAt) return { text: 'Not run', tone: 'muted', meta: `${d.widgets} widgets` };
  return { text: 'Live', tone: 'green', meta: `${ago(d.updatedAt)}, ${d.widgets} widgets` };
}

function NewDashboard({
  projects,
  onDone,
}: {
  projects: { id: string; name: string }[];
  onDone: (note: string | null) => void;
}) {
  const [title, setTitle] = useState('');
  const [project, setProject] = useState(projects[0]?.id ?? '');
  const create = async () => {
    const r = await orca.plugin
      .request('dash.create', { projectId: project, title })
      .catch((e: Error) => ({ opened: false, message: e.message, file: '' }));
    onDone(r.opened ? null : r.message);
  };
  return (
    <div className="sk-form">
      <label className="sk-label">
        Name
        <Input
          autoFocus
          value={title}
          placeholder="Weekly sales"
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && title.trim() && void create()}
        />
      </label>
      {projects.length > 1 ? (
        <label className="sk-label">
          Project
          <select className="sk-select" value={project} onChange={(e) => setProject(e.target.value)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <p className="sk-note">
        Saved in the project’s .strukt/dashboards, so you commit it with the code. It opens in a tab where you
        add widgets.
      </p>
      <div className="sk-actions end">
        <Button size="sm" variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!title.trim() || !project}
          onClick={() => void create()}
        >
          Create and open
        </Button>
      </div>
    </div>
  );
}

const AI_STATUS: Record<AiSessionView['status'], { text: string; tone: Tone }> = {
  starting: { text: 'Starting', tone: 'muted' },
  working: { text: 'Working', tone: 'blue' },
  plan: { text: 'Plan waits for you', tone: 'yellow' },
  built: { text: 'Built', tone: 'green' },
  closed: { text: 'Closed', tone: 'muted' },
};

/** Build with AI: what you want to see, in which project, and which agent builds it. */
function BuildWithAi({
  projects,
  onDone,
}: {
  projects: { id: string; name: string }[];
  onDone: (note: string | null) => void;
}) {
  const [goal, setGoal] = useState('');
  const [project, setProject] = useState(projects[0]?.id ?? '');
  const [agent, setAgent] = useState<'claude' | 'codex'>('claude');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The project's connections: the agent reads only from these, so none means nothing to build from. */
  const [conns, setConns] = useState<ConnectionView[] | null>(null);
  /**
   * Whether the project had nothing to build from when the form opened. Then a connection you add
   * in its Connections tab says it was added. A project that had some says nothing.
   */
  const [startedEmpty, setStartedEmpty] = useState<boolean | null>(null);
  useEffect(() => {
    setConns(null);
    setStartedEmpty(null);
    if (!project) return;
    let alive = true;
    let wait: ReturnType<typeof setTimeout> | null = null;
    const load = () =>
      orca.plugin
        .request('conn.list', { projectId: project })
        .then((r) => {
          if (!alive) return;
          setConns(r.connections);
          const ready = r.connections.some(isReady);
          setStartedEmpty((was) => was ?? !ready);
        })
        .catch(() => alive && setConns((c) => c ?? []));
    void load();
    // A connection added, removed or given its secret anywhere (the worker sends dash.changed).
    const sub = orca.plugin.on('dash.changed', () => {
      if (wait) return;
      wait = setTimeout(() => {
        wait = null;
        void load();
      }, 300);
    });
    return () => {
      alive = false;
      if (wait) clearTimeout(wait);
      sub.dispose();
    };
  }, [project]);
  const usable = (conns ?? []).filter(isReady);
  const why = conns ? notReadyReason(conns) : null;
  const start = async () => {
    setStarting(true);
    setError(null);
    const r = await orca.plugin
      .request('ai.start', { projectId: project, goal, agent, dashboardId: null })
      .then(() => null)
      .catch((e: Error) => e.message);
    setStarting(false);
    if (r) setError(r);
    else onDone(null);
  };
  const projectName = projects.find((p) => p.id === project)?.name ?? 'This project';
  return (
    <div className="sk-form">
      <label className="sk-label">
        What do you want to see?
        <Textarea
          autoFocus
          rows={3}
          value={goal}
          placeholder="Deploys this week, failures and build time"
          onChange={(e) => setGoal(e.target.value)}
        />
      </label>
      <div className="sk-form-row">
        {projects.length > 1 ? (
          <label className="sk-label">
            Project
            <select className="sk-select" value={project} onChange={(e) => setProject(e.target.value)}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="sk-label">
          Agent
          <select
            className="sk-select"
            value={agent}
            onChange={(e) => setAgent(e.target.value as 'claude' | 'codex')}
          >
            <option value="claude">Claude Code</option>
            <option value="codex">Codex</option>
          </select>
        </label>
      </div>
      {conns && !usable.length ? (
        <div className="sk-callout">
          <p>
            {why === 'none'
              ? `${projectName} has no data connections yet. The agent builds from an MCP server or an API you add.`
              : why === 'sign_in'
                ? `Sign in to ${projectName}’s connections before the agent can read them.`
                : `${projectName}’s connections need a secret before the agent can read them.`}
          </p>
          <Button
            size="sm"
            icon={<Plus size={13} />}
            onClick={() => void orca.plugin.request('conn.open', { projectId: project })}
          >
            {why === 'none' ? 'Add a connection' : 'Open Connections'}
          </Button>
        </div>
      ) : (
        <>
          {conns && startedEmpty ? (
            <div className="sk-callout ok" role="status">
              <p>{`${usable.length === 1 ? 'Connection' : 'Connections'} added: ${usable.map((c) => c.title).join(', ')}.`}</p>
            </div>
          ) : null}
          <p className="sk-note">
            {conns
              ? `It reads ${usable.map((c) => c.title).join(', ')}: samples read-only calls and proposes a dashboard drawn on real rows. It uses your agent account. Nothing is saved until you build the plan.`
              : 'Checking the project’s connections'}
          </p>
        </>
      )}
      {error ? <p className="sk-err">{error}</p> : null}
      <div className="sk-actions end">
        <Button size="sm" variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!project || starting || !usable.length || !goal.trim()}
          onClick={() => void start()}
        >
          {starting ? 'Starting' : 'Start'}
        </Button>
      </div>
    </div>
  );
}

type AddMode = 'ai' | 'new';
/**
 * Adding a dashboard, in one place: Build with AI or New dashboard as two tabs of the same form,
 * opened inside the project's card. Closing it puts the card back as it was.
 */
function AddDashboard({
  mode,
  setMode,
  projects,
  onDone,
}: {
  mode: AddMode;
  setMode: (m: AddMode) => void;
  projects: { id: string; name: string }[];
  onDone: (note: string | null) => void;
}) {
  return (
    <div className="sk-add">
      <div className="sk-add-head">
        <div className="sk-add-tabs" role="tablist" aria-label="Add a dashboard">
          <button
            role="tab"
            aria-selected={mode === 'ai'}
            className={mode === 'ai' ? 'on' : ''}
            onClick={() => setMode('ai')}
          >
            <Sparkles size={13} aria-hidden="true" />
            Build with AI
          </button>
          <button
            role="tab"
            aria-selected={mode === 'new'}
            className={mode === 'new' ? 'on' : ''}
            onClick={() => setMode('new')}
          >
            <Plus size={13} aria-hidden="true" />
            New dashboard
          </button>
        </div>
        <IconButton size="sm" label="Close" icon={<X size={14} />} onClick={() => onDone(null)} />
      </div>
      <div className="sk-add-body" key={mode}>
        {mode === 'ai' ? (
          <BuildWithAi projects={projects} onDone={onDone} />
        ) : (
          <NewDashboard projects={projects} onDone={onDone} />
        )}
      </div>
    </div>
  );
}

function DashboardsPanel() {
  const [list, setList] = useState<DashboardEntry[] | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [conns, setConns] = useState<Record<string, ConnectionView[]>>({});
  /** The add form, open in the project's card (or at the top without a project in focus). */
  const [adding, setAdding] = useState<AddMode | null>(null);
  const making = adding === 'new';
  const asking = adding === 'ai';
  const setMaking = (on: boolean) => setAdding(on ? 'new' : null);
  const setAsking = (on: boolean) => setAdding(on ? 'ai' : null);
  const [builds, setBuilds] = useState<AiSessionView[]>([]);
  const [note, setNote] = useState<string | null>(null);
  /** The project of the workspace in focus in Orca: the panel leads with it. */
  const [focus, setFocus] = useState<{
    projectId: string | null;
    projectName: string | null;
    workspaceName: string | null;
  } | null>(null);
  const focusRef = useRef<string | null>(null);
  const [othersOpen, setOthersOpen] = useState(() => {
    try {
      return localStorage.getItem('strukt.dash.others') === 'open';
    } catch {
      return false;
    }
  });
  const toggleOthers = () => {
    setOthersOpen((o) => {
      try {
        localStorage.setItem('strukt.dash.others', o ? 'closed' : 'open');
      } catch {
        // A private window: not remembered.
      }
      return !o;
    });
  };

  const load = async () => {
    try {
      const [l, p] = await Promise.all([orca.plugin.request('dash.list'), orca.plugin.request('proj.list')]);
      setList(l.dashboards);
      setProjects(p.projects);
      const withDash = [
        ...new Set([
          ...l.dashboards.map((d) => d.projectId),
          ...(focusRef.current ? [focusRef.current] : []),
        ]),
      ];
      const c = await Promise.all(
        withDash.map((id) =>
          orca.plugin
            .request('conn.list', { projectId: id })
            .then((r) => [id, r.connections] as const)
            .catch(() => [id, []] as const),
        ),
      );
      setConns(Object.fromEntries(c));
      setBuilds((await orca.plugin.request('ai.list').catch(() => ({ sessions: [] }))).sessions);
      setNote(null);
    } catch (e) {
      setNote((e as Error).message);
      setTimeout(() => void load(), 2000);
    }
  };
  useEffect(() => {
    syncTheme();
    let wait: ReturnType<typeof setTimeout> | null = null;
    const subs = [
      orca.on('theme', syncTheme),
      // The workspace in focus: sent at once, then whenever you switch in Orca.
      orca.on('workspace.changed', (e: { context: { workspaceId?: string } | null }) => {
        void orca.plugin.request('proj.of', { workspaceId: e?.context?.workspaceId ?? null }).then((f) => {
          const changedProject = focusRef.current !== f.projectId;
          focusRef.current = f.projectId;
          setFocus(f);
          if (changedProject) void load();
        });
      }),
      orca.plugin.on('dash.changed', () => {
        if (wait) return;
        wait = setTimeout(() => {
          wait = null;
          void load();
        }, 800);
      }),
    ];
    void load();
    return () => subs.forEach((s) => s.dispose());
  }, []);

  /** A finished build opens its dashboard, one in progress its build page. */
  const openBuild = (b: AiSessionView) =>
    void (b.status === 'built' && b.built
      ? orca.plugin.request('dash.open', { projectId: b.projectId, file: b.built.path })
      : orca.plugin.request('ai.open', { sessionId: b.id }));
  const open = (d: DashboardEntry) =>
    void orca.plugin
      .request('dash.open', { projectId: d.projectId, file: d.file })
      .then((r) => setNote(r.opened ? null : r.message));
  const byProject = new Map<string, DashboardEntry[]>();
  for (const d of list ?? []) byProject.set(d.projectId, [...(byProject.get(d.projectId) ?? []), d]);
  const waiting = (list ?? []).filter((d) => d.waiting).length;
  const fid = focus?.projectId ?? null;
  /** New and With AI sit in the header, except when the project in focus has none yet: its card offers them. */
  const headerAdds = !(fid && list && !byProject.has(fid));
  const others = [...byProject].filter(([pid]) => pid !== fid);
  /** For the forms: the project in focus first, then those with dashboards. */
  const ordered = [...projects].sort(
    (a, b) =>
      Number(b.id === fid) - Number(a.id === fid) ||
      Number((list ?? []).some((d) => d.projectId === b.id)) -
        Number((list ?? []).some((d) => d.projectId === a.id)),
  );

  const projectPanel = (pid: string, items: DashboardEntry[]) => {
    const c = conns[pid] ?? [];
    const missing = c.filter((x) => x.status === 'needs_secrets').length;
    return (
      <Panel
        key={pid}
        title={items[0]?.projectName ?? focus?.projectName ?? 'This project'}
        count={items.length}
        rows
        right={
          <Tooltip
            content={
              c.length
                ? c
                    .map(
                      (x) =>
                        `${x.title}: ${x.status === 'needs_secrets' ? 'needs a secret' : x.status === 'connected' ? 'connected' : 'ready'}`,
                    )
                    .join('\n')
                : 'No connections yet. Add one from a dashboard’s Connections tab'
            }
          >
            <span tabIndex={0}>
              <Pill tone={missing ? 'yellow' : c.length ? 'muted' : 'muted'} dot={missing > 0}>
                {`${c.length} connection${c.length === 1 ? '' : 's'}`}
              </Pill>
            </span>
          </Tooltip>
        }
      >
        {adding && pid === fid ? (
          <div className="sk-add-in-card">
            <AddDashboard
              mode={adding}
              setMode={setAdding}
              projects={ordered.filter((x) => x.id === fid)}
              onDone={(n) => {
                setAdding(null);
                setNote(n);
                void load();
              }}
            />
          </div>
        ) : null}
        {items.map((d) => {
          const st = status(d);
          return (
            <PanelRow
              key={d.file}
              className="sk-click"
              onClick={() => open(d)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && open(d)}
            >
              <LayoutDashboard size={15} className="sk-row-icon" aria-hidden="true" />
              <div className="sk-grow">
                <RowText title={d.title} meta={st.meta} />
              </div>
              {d.legacy ? (
                <Tooltip content="This older name isn’t read by the Strukt app. Rename it to Strukt’s dashboards/<id>.json so both apps share it.">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      void orca.plugin
                        .request('dash.migrate', { projectId: d.projectId, file: d.file })
                        .then(() => load());
                    }}
                  >
                    Rename for Strukt
                  </Button>
                </Tooltip>
              ) : null}
              <Pill tone={st.tone} dot>
                {st.text}
              </Pill>
            </PanelRow>
          );
        })}
      </Panel>
    );
  };

  return (
    <div className="sk">
      <Head
        title="Dashboards"
        sub={
          !list
            ? 'Loading'
            : fid
              ? `${byProject.get(fid)?.length ?? 0} in ${focus?.projectName ?? 'this project'}${others.length ? `, ${others.reduce((n, [, i]) => n + i.length, 0)} in other projects` : ''}${waiting ? `, ${waiting} wait on you` : ''}`
              : list.length
                ? `${list.length} in ${byProject.size} project${byProject.size === 1 ? '' : 's'}${waiting ? `, ${waiting} wait on you` : ''}`
                : 'None yet'
        }
        right={
          <>
            <Tooltip content="Look again">
              <IconButton
                size="sm"
                label="Look again"
                icon={<RefreshCw size={14} />}
                onClick={() => void load()}
              />
            </Tooltip>
            {headerAdds ? (
              <>
                <Tooltip content="An agent proposes a dashboard drawn on real rows, and you build it">
                  <Button size="sm" icon={<Sparkles size={14} />} onClick={() => setAsking(true)}>
                    With AI
                  </Button>
                </Tooltip>
                <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setMaking(true)}>
                  New
                </Button>
              </>
            ) : null}
          </>
        }
      />
      {note ? <p className="sk-err">{note}</p> : null}
      {builds.length ? (
        <Panel title="Building with AI" count={builds.length} rows>
          {builds.map((b) => (
            <PanelRow
              key={b.id}
              className="sk-click"
              role="button"
              tabIndex={0}
              onClick={() => openBuild(b)}
              onKeyDown={(e) => e.key === 'Enter' && openBuild(b)}
            >
              <Sparkles size={15} className="sk-row-icon" aria-hidden="true" />
              <div className="sk-grow">
                <RowText
                  title={
                    b.plan?.preview.spec.title ??
                    (b.dashboardId ? `Change ${b.dashboardId}` : b.goal || 'New dashboard')
                  }
                  meta={
                    b.status === 'built' && b.built
                      ? `Built, saved in ${b.built.path}`
                      : b.needsYou
                        ? `${b.agent === 'codex' ? 'Codex' : 'Claude Code'} asks you something in its terminal`
                        : b.note && b.status === 'closed'
                          ? b.note
                          : `${b.projectName}, ${b.agent === 'codex' ? 'Codex' : 'Claude Code'}`
                  }
                />
              </div>
              {b.needsYou ? (
                <Tooltip content="Show its terminal to answer it">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={(e) => {
                      e.stopPropagation();
                      void orca.plugin.request('ai.focus', { sessionId: b.id });
                    }}
                  >
                    Answer
                  </Button>
                </Tooltip>
              ) : (
                <Pill tone={AI_STATUS[b.status].tone} dot>
                  {AI_STATUS[b.status].text}
                </Pill>
              )}
            </PanelRow>
          ))}
        </Panel>
      ) : null}
      {adding && !fid ? (
        <Panel>
          <AddDashboard
            mode={adding}
            setMode={setAdding}
            projects={ordered}
            onDone={(n) => {
              setAdding(null);
              setNote(n);
              void load();
            }}
          />
        </Panel>
      ) : null}
      {list && !list.length && !making && !asking && !fid ? (
        <div className="sk-empty">
          <b>No dashboards yet</b>A dashboard reads rows from MCP servers and HTTP APIs and draws them as
          charts, tables and numbers. It’s a file in the project you commit.
          <div className="sk-actions" style={{ justifyContent: 'center', marginTop: 10 }}>
            <Button size="sm" icon={<Sparkles size={14} />} onClick={() => setAsking(true)}>
              Build with AI
            </Button>
            <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setMaking(true)}>
              New dashboard
            </Button>
          </div>
        </div>
      ) : null}
      {list && fid ? (
        <>
          <div className="sk-section-label">This project</div>
          {byProject.has(fid) ? (
            projectPanel(fid, byProject.get(fid)!)
          ) : (
            <Panel title={focus?.projectName ?? 'This project'}>
              {adding ? (
                <AddDashboard
                  mode={adding}
                  setMode={setAdding}
                  projects={ordered.filter((x) => x.id === fid)}
                  onDone={(n) => {
                    setAdding(null);
                    setNote(n);
                    void load();
                  }}
                />
              ) : (
                <>
                  <p className="sk-note">{`No dashboards in ${focus?.projectName ?? 'this project'} yet. One reads rows from its MCP servers and APIs and draws them as charts, tables and numbers.`}</p>
                  <div className="sk-actions" style={{ marginTop: 10 }}>
                    <Button size="sm" icon={<Sparkles size={14} />} onClick={() => setAsking(true)}>
                      Build with AI
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Plus size={14} />}
                      onClick={() => setMaking(true)}
                    >
                      New dashboard
                    </Button>
                  </div>
                </>
              )}
            </Panel>
          )}
          {others.length ? (
            <>
              <button className="sk-group-toggle sk-others" aria-expanded={othersOpen} onClick={toggleOthers}>
                {othersOpen ? (
                  <ChevronDown size={14} aria-hidden="true" />
                ) : (
                  <ChevronRight size={14} aria-hidden="true" />
                )}
                Other projects
                <span className="sk-others-count">
                  {(() => {
                    const n = others.reduce((m, [, i]) => m + i.length, 0);
                    return `${others.length} project${others.length === 1 ? '' : 's'}, ${n} dashboard${n === 1 ? '' : 's'}`;
                  })()}
                </span>
              </button>
              {othersOpen ? others.map(([pid, items]) => projectPanel(pid, items)) : null}
            </>
          ) : null}
        </>
      ) : (
        [...byProject].map(([pid, items]) => projectPanel(pid, items))
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<DashboardsPanel />);
