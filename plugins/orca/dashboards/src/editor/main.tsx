// The dashboard editor: Orca's full-size surface for a `.dashboard.json` file. It shows the
// dashboard with Strukt's UI-kit widgets, builds it with Strukt's own builder (add widgets from
// the catalog, pick a connection's tool, test it, arrange the grid, undo and redo), and manages
// the project's connections. Edits go to the open document, so the tab shows unsaved changes and
// ⌘S writes the file, like any editor. Data comes from the plugin's worker (frames have no network).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Redo2, Undo2 } from 'lucide-react';
import { DashboardGrid } from '@strukt/ui-kit/dashboard';
import type { DashboardSource, DashboardSpec, SourceFix } from '@strukt/shared/browser';
import type { EditorSession, OrcaFrameApi } from 'orca/frame';
import {
  AddWidget,
  EditGrid,
  Inspector,
  compact,
  dropUnusedSources,
  placeWidget,
  record,
  redo,
  startHistory,
  undo,
  type Box,
  type History,
  type DashboardServer,
} from '@strukt/ui-kit/builder';
import { KitHostProvider } from '@strukt/ui-kit';
import { setBuilderProject, useServerTools } from './tools';
import { Connections } from './Connections';
import { AiAsk, AiBuild } from './AiBuild';
import { Mark } from '@strukt/orca-shared/Head';
import type { DashboardView, PendingCall } from '../protocol';
import '@strukt/ui-kit/tokens.css';
import './orca-tokens.css';

const orca = (window as unknown as { orca: OrcaFrameApi }).orca;

/** Strukt's tokens switch on data-theme; Orca marks <html> light or dark. */
function syncTheme() {
  const light = document.documentElement.classList.contains('light');
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
}

const ago = (t: number, now: number) => {
  const s = Math.max(0, Math.round((now - t) / 1000));
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};
const textOf = (spec: DashboardSpec) => `${JSON.stringify(spec, null, 2)}\n`;
const same = (a: DashboardSpec, b: DashboardSpec) => JSON.stringify(a) === JSON.stringify(b);

function Pending({ calls, onAllow }: { calls: PendingCall[]; onAllow: (ids: string[]) => void }) {
  const review = calls.filter((c) => c.kind === 'review');
  const unmarked = calls.filter((c) => c.kind === 'unmarked');
  return (
    <>
      {review.length ? (
        <div className="dash-note" id="review">
          <p>
            <span className="lead">Confirm the calls.</span>
            This dashboard reads{' '}
            {review
              .map((c) => <code key={c.callId}>{c.tool}</code>)
              .reduce<React.ReactNode[]>((a, n, i) => (i ? [...a, ', ', n] : [n]), [])}
            . Each tool is marked read-only by its server.
          </p>
          <button className="dash-btn primary" onClick={() => onAllow(review.map((c) => c.callId))}>
            Run the calls
          </button>
        </div>
      ) : null}
      {unmarked.map((c) => (
        <div className="dash-note warn" key={c.callId}>
          <p>
            <span className="lead">Not marked read-only.</span>
            <code>{c.tool}</code> on <code>{c.server}</code> could change something. Allow this exact call?
          </p>
          <button className="dash-btn" onClick={() => onAllow([c.callId])}>
            Allow this call
          </button>
        </div>
      ))}
    </>
  );
}

type Tab = 'dashboard' | 'connections';

/**
 * The widget editor's head: the widget's name, Close, and tabs for Strukt's inspector sections
 * (Component, Props, Link, Data source). Only the open tab's section shows, so it's clear which
 * part you're changing. Strukt's own head row is hidden in favor of this one.
 */
function InspectorHead({
  title,
  tab,
  setTab,
  onClose,
}: {
  title: string;
  tab: string;
  setTab: (t: string) => void;
  onClose: () => void;
}) {
  const [have, setHave] = useState<string[]>([]);
  useEffect(() => {
    const t = setTimeout(() => {
      const found = TABS.filter((n) => document.querySelector(`.insp-body section[aria-label="${n}"]`));
      setHave(found);
      if (!found.includes(tab)) setTab(found[0] ?? 'Component');
    }, 0);
    return () => clearTimeout(t);
  }, [title]);
  return (
    <div className="insp-head">
      <div className="insp-title">
        <b>{title}</b>
        <button className="insp-close" aria-label="Close the widget editor" title="Close" onClick={onClose}>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      {have.length > 1 ? (
        <div className="insp-tabs" role="tablist" aria-label="Widget settings">
          {have.map((n) => (
            <button
              key={n}
              role="tab"
              aria-selected={tab === n}
              className={tab === n ? 'on' : ''}
              onClick={() => setTab(n)}
            >
              {n === 'Source' ? 'Data source' : n}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
const TABS = ['Component', 'Props', 'Link', 'Source'];

/**
 * The dashboard's title and description, edited in place while editing. Saved as you type like
 * every other change, and part of Undo. An empty title isn't saved (a dashboard needs one).
 */
function MetaFields({
  spec,
  onChange,
}: {
  spec: DashboardSpec;
  onChange: (next: DashboardSpec, key: string) => void;
}) {
  const [title, setTitle] = useState(spec.title);
  useEffect(() => setTitle(spec.title), [spec.title]);
  return (
    <div className="meta-fields">
      <input
        className="meta-title"
        aria-label="Dashboard title"
        value={title}
        maxLength={80}
        placeholder="Dashboard title"
        onChange={(e) => {
          setTitle(e.target.value);
          if (e.target.value.trim()) onChange({ ...spec, title: e.target.value }, 'meta:title');
        }}
        onBlur={() => !title.trim() && setTitle(spec.title)}
      />
      <input
        className="meta-desc"
        aria-label="Dashboard description"
        value={spec.description ?? ''}
        maxLength={300}
        placeholder="Add a description: what it shows, for whom"
        onChange={(e) => {
          const next = { ...spec } as DashboardSpec & { description?: string };
          if (e.target.value) next.description = e.target.value;
          else delete next.description;
          onChange(next, 'meta:description');
        }}
      />
    </div>
  );
}

function App() {
  const [text, setText] = useState<string | null>(null);
  const [view, setView] = useState<DashboardView | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [tab, setTab] = useState<Tab>('dashboard');
  const [history, setHistory] = useState<History | null>(null);
  const [preview, setPreview] = useState<DashboardSpec | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingConn, setAddingConn] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  /** Opened as a build with AI (an opener naming a session): that view instead of a dashboard. */
  const [aiSession, setAiSession] = useState<string | null>(null);
  /** Opened for a project's connections alone (a project with no dashboards yet). */
  const [connsOnly, setConnsOnly] = useState<{ projectId: string; projectName: string } | null>(null);
  const [aiAsk, setAiAsk] = useState(false);
  /** The widget editor's open tab, kept while you move between widgets. */
  const [inspTab, setInspTab] = useState('Component');
  const workspaceId = useRef<string | null>(null);
  const textRef = useRef<string | null>(null);
  const session = useRef<EditorSession<string> | null>(null);
  /** The dashboard file in Strukt's layout this tab edits, when it opened through an opener. */
  const linked = useRef<{ projectId: string; file: string; workspaceId?: string } | null>(null);
  const [linkedFile, setLinkedFile] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writing = useRef(false);
  const editingRef = useRef(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  /** The dashboard is committed and this tab is in the project's main folder: a change can go to its own workspace. */
  const [shared, setShared] = useState(false);
  const [branching, setBranching] = useState<string | null>(null);
  useEffect(() => {
    const l = linked.current;
    if (!linkedFile || !l) return;
    void orca.plugin
      .request('dash.committed', { projectId: l.projectId, file: l.file, workspaceId: workspaceId.current })
      .then((r) => setShared(r.committed && r.mainFolder))
      .catch(() => setShared(false));
  }, [linkedFile]);
  const branch = async () => {
    const l = linked.current;
    if (!l || !textRef.current) return;
    setBranching('Making a workspace…');
    try {
      const r = await orca.plugin.request(
        'dash.branch',
        { projectId: l.projectId, file: l.file, text: textRef.current, workspaceId: workspaceId.current },
        { timeoutMs: 60_000 },
      );
      setBranching(`Opened in ${r.name}. Change it there and open a PR.`);
    } catch (e) {
      setBranching((e as Error).message);
    }
  };
  // The header's height, so the inspector opens below it and never covers Done.
  const headRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = headRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      document.documentElement.style.setProperty('--head-h', `${el.offsetHeight}px`),
    );
    ro.observe(el);
    return () => ro.disconnect();
  });

  const [failure, setFailure] = useState<string | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Reads the dashboard's data; a refused or failed read is shown and tried again shortly. */
  const load = useCallback(async () => {
    if (textRef.current === null) return;
    try {
      const v = await orca.plugin.request('dash.view', {
        text: textRef.current,
        workspaceId: workspaceId.current,
      });
      setView(v);
      setBuilderProject(v.projectId);
      setFailure(null);
      setNow(Date.now());
    } catch (e) {
      setFailure((e as Error).message);
      if (!retry.current)
        retry.current = setTimeout(() => {
          retry.current = null;
          void load();
        }, 3000);
    }
  }, []);

  useEffect(() => {
    syncTheme();
    let wait: ReturnType<typeof setTimeout> | null = null;
    const soon = () => {
      if (wait) return;
      wait = setTimeout(() => {
        wait = null;
        void load().catch(() => undefined);
      }, 600);
    };
    const subs = [orca.on('theme', () => syncTheme()), orca.plugin.on('dash.changed', soon)];
    void (async () => {
      const ctx = await orca.host.call('workspace.readContext').catch(() => null);
      workspaceId.current = ctx?.workspaceId ?? null;
      const doc = await orca.document!.session({ debounceMs: 300 });
      // An opener (`.strukt-dashboard`) names the dashboard file in Strukt's layout: read and save
      // that file through the worker. An older `*.dashboard.json` is the dashboard itself.
      let opener: { projectId?: unknown; file?: unknown; session?: unknown; workspaceId?: unknown } | null;
      try {
        opener = JSON.parse(doc.value) as {
          projectId?: unknown;
          file?: unknown;
          session?: unknown;
          workspaceId?: unknown;
        };
      } catch {
        opener = null;
      }
      if (opener && typeof opener.session === 'string') {
        setAiSession(opener.session);
        return;
      }
      const o = opener as { connections?: unknown; projectId?: unknown; projectName?: unknown } | null;
      if (o && o.connections === true && typeof o.projectId === 'string') {
        setConnsOnly({
          projectId: o.projectId,
          projectName: typeof o.projectName === 'string' ? o.projectName : 'This project',
        });
        return;
      }
      if (
        opener &&
        typeof opener.projectId === 'string' &&
        typeof opener.file === 'string' &&
        !('widgets' in opener)
      ) {
        // The workspace it opened in: the tab stays on that branch's file.
        const l = {
          projectId: opener.projectId,
          file: opener.file,
          ...(typeof opener.workspaceId === 'string' ? { workspaceId: opener.workspaceId } : {}),
        };
        linked.current = l;
        setLinkedFile(l.file);
        const r = await orca.plugin.request('dash.read', l);
        textRef.current = r.text;
        setText(r.text);
        // The file changed outside (the Strukt app, git, Source view): show it, unless you are editing.
        subs.push(
          orca.plugin.on('dash.changed', () => {
            if (editingRef.current || writing.current) return;
            void orca.plugin.request('dash.read', l).then((x) => {
              if (x.text !== textRef.current) {
                textRef.current = x.text;
                setText(x.text);
              }
            });
          }),
        );
        return;
      }
      session.current = doc;
      setReadOnly(doc.readOnly);
      textRef.current = doc.value;
      setText(doc.value);
      subs.push(
        doc.onReplace((v) => {
          // Changed outside (Source view, git, another tab): what you were editing starts over from it.
          textRef.current = v;
          setText(v);
          setHistory(null);
          setSelected(null);
        }),
      );
    })();
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      subs.forEach((s) => s.dispose());
      clearInterval(tick);
    };
  }, [load]);

  useEffect(() => {
    void load().catch(() => undefined);
  }, [text, load]);

  // Switching between the dashboard and its connections starts at the top.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [tab]);

  // ---- editing: a linked file is saved as you go through the worker; an older file goes to the
  // document (the tab shows it unsaved and ⌘S writes it) ----
  const write = (spec: DashboardSpec) => {
    const t = textOf(spec);
    textRef.current = t;
    setText(t);
    const l = linked.current;
    if (!l) return session.current?.change(t);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      writing.current = true;
      void orca.plugin
        .request('dash.write', { ...l, text: t })
        .then(() => setSaveNote(null))
        .catch((e: Error) => setSaveNote(`Not saved: ${e.message}`))
        .finally(() => setTimeout(() => (writing.current = false), 1000));
    }, 400);
  };
  const commit = (next: DashboardSpec, key: string | null = null) => {
    setPreview(null);
    setHistory((h) => {
      if (!h) return h;
      const n = record(h, next, key);
      if (n !== h) write(n.present);
      return n;
    });
  };
  const step = (f: (h: History) => History) =>
    setHistory((h) => {
      if (!h) return h;
      const n = f(h);
      if (n !== h) write(n.present);
      return n;
    });
  const startEditing = () => {
    if (!view?.spec) return;
    setHistory(startHistory(view.spec));
    setTab('dashboard');
  };
  const done = () => {
    if (history) {
      const tidy = dropUnusedSources(history.present);
      if (!same(tidy, history.present)) write(tidy);
    }
    setHistory(null);
    setSelected(null);
    setPreview(null);
  };

  useEffect(() => {
    if (!history) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]') || t.isContentEditable))
        return;
      e.preventDefault();
      step(e.shiftKey ? redo : undo);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [history !== null]);

  const place = (id: string, to: Partial<Box>, finished: boolean) => {
    if (!history) return;
    const next = placeWidget(history.present, id, to);
    if (!finished) return setPreview(next ?? history.present);
    setPreview(null);
    if (next) commit(next);
  };

  const refresh = async () => {
    if (textRef.current === null) return;
    setBusy(true);
    await orca.plugin
      .request('dash.refresh', { text: textRef.current, workspaceId: workspaceId.current })
      .catch(() => undefined);
    setBusy(false);
    await load();
  };
  const allow = async (callIds: string[]) => {
    if (textRef.current === null) return;
    setBusy(true);
    await orca.plugin
      .request('dash.allow', { text: textRef.current, workspaceId: workspaceId.current, callIds })
      .catch(() => undefined);
    setBusy(false);
    await load();
  };
  const onFix = (fix: SourceFix) => {
    if (fix === 'refresh') void refresh();
    else if (fix === 'connect') setTab('connections');
    else if (fix === 'change') startEditing();
    else if (fix === 'review-calls' || fix === 'review-call')
      document.querySelector('.dash-note')?.scrollIntoView({ behavior: 'smooth' });
  };
  const testSource = async (_id: string, source: DashboardSource, vars?: Record<string, unknown>) => {
    if (!view?.projectId) return { rows: [], ms: 0, error: 'Open this dashboard from a project first.' };
    return orca.plugin.request(
      'dash.test',
      { projectId: view.projectId, source, ...(vars ? { vars } : {}) },
      { timeoutMs: 60_000 },
    );
  };

  const updated = useMemo(() => {
    const ts = Object.values(view?.results ?? {})
      .map((r) => r.updatedAt ?? 0)
      .filter(Boolean);
    return ts.length ? Math.min(...ts) : null;
  }, [view]);
  const servers: DashboardServer[] = useMemo(
    () => (view?.servers ?? []).map((s) => ({ id: s.id, displayName: s.displayName, usable: s.usable })),
    [view],
  );

  if (aiSession) return <AiBuild sessionId={aiSession} />;
  if (connsOnly)
    return (
      <div className="frame">
        <header className="dhead">
          <div className="dhead-row">
            <div className="head-text titled">
              <Mark size={20} />
              <div style={{ minWidth: 0 }}>
                <h1 className="dash-title">Connections</h1>
                <div className="dash-meta">{`${connsOnly.projectName}, the MCP servers and APIs its dashboards read`}</div>
              </div>
            </div>
            <div className="head-actions">
              <button className="dash-btn primary" onClick={() => setAddingConn(true)}>
                Add connection
              </button>
            </div>
          </div>
        </header>
        <div className="dash">
          <Connections
            projectId={connsOnly.projectId}
            projectName={connsOnly.projectName}
            adding={addingConn}
            onAdding={setAddingConn}
            onChanged={() => undefined}
          />
        </div>
      </div>
    );
  if (!view)
    return (
      <div className="dash">
        <p className="dash-meta">
          {failure
            ? `Couldn't read the dashboard's data yet (${failure}). Trying again…`
            : 'Loading the dashboard…'}
        </p>
      </div>
    );
  if (!view.ok || !view.spec)
    return (
      <div className="dash">
        <div className="dash-note bad">
          <div>
            <p>
              <span className="lead">This file isn't a dashboard yet.</span>Fix it in Source.
            </p>
            <ul className="dash-issues">
              {view.issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    );

  const editing = history !== null;
  editingRef.current = editing;
  const spec = editing ? history.present : view.spec;
  const shown = preview ?? spec;
  const selectedWidget = editing ? (spec.widgets.find((w) => w.id === selected) ?? null) : null;
  const empty = spec.widgets.length === 0;

  return (
    <div className={`frame ${selectedWidget && tab === 'dashboard' ? 'inspecting' : ''}`}>
      <header className="dhead" ref={headRef}>
        <div className="dhead-row">
          <div className="head-text titled">
            <Mark size={20} />
            <div style={{ minWidth: 0 }}>
              {editing ? (
                <MetaFields spec={spec} onChange={(next, key) => commit(next, key)} />
              ) : (
                <h1 className="dash-title">{spec.title}</h1>
              )}
              <div className="dash-meta">
                {[
                  view.projectName,
                  editing
                    ? linkedFile
                      ? 'editing, saved as you go'
                      : 'editing, changes go to the file and ⌘S saves it'
                    : updated
                      ? `updated ${ago(updated, now)}`
                      : null,
                  linkedFile && !editing ? linkedFile : null,
                ]
                  .filter(Boolean)
                  .join(', ')}
              </div>
              {spec.description && !editing ? <div className="dash-meta">{spec.description}</div> : null}
              {branching ? (
                <div className="dash-meta" role="status">
                  {branching}
                </div>
              ) : shared && editing ? (
                <div className="dash-meta">Committed: your edits show as changes in git in this folder.</div>
              ) : null}
            </div>
          </div>
          <div className="head-actions">
            {tab === 'connections' ? (
              <>
                <button
                  className={`dash-btn ${editing ? '' : 'primary'}`}
                  onClick={() => setAddingConn(true)}
                >
                  Add connection
                </button>
                {editing ? (
                  <button className="dash-btn primary" onClick={done}>
                    Done
                  </button>
                ) : null}
              </>
            ) : editing ? (
              <>
                <span className="undo-pair" role="group" aria-label="History">
                  <button
                    className="dash-icon"
                    disabled={!history.past.length}
                    onClick={() => step(undo)}
                    aria-label="Undo"
                    title="Undo (⌘Z)"
                  >
                    <Undo2 size={15} aria-hidden="true" />
                  </button>
                  <button
                    className="dash-icon"
                    disabled={!history.future.length}
                    onClick={() => step(redo)}
                    aria-label="Redo"
                    title="Redo (⇧⌘Z)"
                  >
                    <Redo2 size={15} aria-hidden="true" />
                  </button>
                </span>
                <button
                  className="dash-btn ghost"
                  disabled={spec.widgets.length < 2}
                  title="Move widgets up to fill empty rows"
                  onClick={() => {
                    const next = { ...spec, widgets: compact(spec.widgets) };
                    if (!same(next, spec)) commit(next);
                  }}
                >
                  Close the gaps
                </button>
                <span className="sep" />
                <button className="dash-btn" onClick={() => setAdding(true)}>
                  Add widget
                </button>
                <button className="dash-btn primary" onClick={done}>
                  Done
                </button>
              </>
            ) : (
              <>
                <button className="dash-btn" disabled={busy} onClick={() => void refresh()}>
                  {busy ? 'Refreshing…' : 'Refresh'}
                </button>
                {shared ? (
                  <button
                    className="dash-btn"
                    disabled={branching === 'Making a workspace…'}
                    onClick={() => void branch()}
                    title="This dashboard is committed. A new workspace on its own branch gets it, so your change is reviewed like code."
                  >
                    Change in a new workspace
                  </button>
                ) : null}
                {linkedFile && view.projectId ? (
                  <button
                    className="dash-btn"
                    aria-expanded={aiAsk}
                    onClick={() => setAiAsk((a) => !a)}
                    title="An agent proposes the change, drawn on real rows, and you confirm it"
                  >
                    Change with AI
                  </button>
                ) : null}
                {!readOnly ? (
                  <button className="dash-btn primary" onClick={startEditing}>
                    Edit
                  </button>
                ) : null}
              </>
            )}
          </div>
        </div>
        {aiAsk && view.projectId ? (
          <AiAsk projectId={view.projectId} dashboardId={spec.id} onClose={() => setAiAsk(false)} />
        ) : null}
        <nav className="dtabs" role="tablist" aria-label="View">
          <button role="tab" aria-selected={tab === 'dashboard'} onClick={() => setTab('dashboard')}>
            Dashboard
            <span className="badge">{spec.widgets.length}</span>
          </button>
          <button role="tab" aria-selected={tab === 'connections'} onClick={() => setTab('connections')}>
            Connections
            <span className="badge">{view.servers.length}</span>
          </button>
        </nav>
      </header>
      <div className="dash">
        {saveNote ? (
          <div className="dash-note bad">
            <p>{saveNote}</p>
          </div>
        ) : null}
        {tab === 'connections' && view.projectId ? (
          <Connections
            projectId={view.projectId}
            projectName={view.projectName}
            adding={addingConn}
            onAdding={setAddingConn}
            onChanged={() => void load()}
          />
        ) : (
          <>
            {!editing ? <Pending calls={view.pending} onAllow={(ids) => void allow(ids)} /> : null}
            {empty ? (
              <div className="empty big">
                <h3>{editing ? 'Add the first widget' : 'This dashboard is empty'}</h3>
                <p className="hint">
                  {view.servers.length
                    ? 'Pick a widget, then a connection’s tool for its rows. Test it, then place it on the grid.'
                    : 'Widgets read rows from a connection. Add an MCP server or an HTTP API first.'}
                </p>
                <div className="actions center">
                  {!view.servers.length ? (
                    <button
                      className="dash-btn"
                      onClick={() => {
                        setTab('connections');
                        setAddingConn(true);
                      }}
                    >
                      Add a connection
                    </button>
                  ) : null}
                  <button
                    className="dash-btn primary"
                    onClick={() => {
                      if (!editing) startEditing();
                      setAdding(true);
                    }}
                  >
                    Add widget
                  </button>
                </div>
              </div>
            ) : editing ? (
              <EditGrid
                widgets={shown.widgets}
                results={view.results}
                selected={selected}
                onSelect={setSelected}
                onPlace={place}
                onCancelDrag={() => setPreview(null)}
              />
            ) : (
              <DashboardGrid
                widgets={spec.widgets}
                results={view.results}
                now={now}
                onOpenLink={(url) => void orca.shell?.openExternal(url)}
                onFix={onFix}
              />
            )}
          </>
        )}
      </div>
      {editing && tab === 'dashboard' && selectedWidget ? (
        <aside className="inspector">
          <InspectorHead
            key={`h${selectedWidget.id}`}
            title={(() => {
              const l = (selectedWidget as { props?: { label?: unknown; title?: unknown } }).props;
              return typeof l?.label === 'string' && l.label
                ? l.label
                : typeof l?.title === 'string' && l.title
                  ? l.title
                  : selectedWidget.id;
            })()}
            tab={inspTab}
            setTab={setInspTab}
            onClose={() => setSelected(null)}
          />
          <div className="insp-body" data-tab={inspTab}>
            <Inspector
              key={selectedWidget.id}
              spec={spec}
              widget={selectedWidget}
              servers={servers}
              onChange={commit}
              onRemove={() => {
                commit({ ...spec, widgets: spec.widgets.filter((x) => x.id !== selectedWidget.id) });
                setSelected(null);
              }}
              onClose={() => setSelected(null)}
              testSource={testSource}
            />
          </div>
        </aside>
      ) : null}
      {editing ? (
        <AddWidget
          open={adding}
          onOpenChange={setAdding}
          spec={spec}
          servers={servers}
          noServers="No connections yet. Add an MCP server or an HTTP API in Connections."
          onConnect={() => {
            setAdding(false);
            setTab('connections');
            setAddingConn(true);
          }}
          onAdd={(next, id) => {
            commit(next);
            setSelected(id);
          }}
        />
      ) : null}
    </div>
  );
}

/** What the builder gets from this editor: a server's tools, listed by the worker. */
const HOST = { useServerTools };

createRoot(document.getElementById('root')!).render(
  <KitHostProvider host={HOST}>
    <App />
  </KitHostProvider>,
);
