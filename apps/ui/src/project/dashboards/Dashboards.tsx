/**
 * Dashboards, for either scope: the project page's Dashboards tab (D18.8), the project's
 * dashboards from `.strukt/dashboards/`, and Home's Dashboards (D18.9), the app's own from
 * Strukt's data folder, whose sources read app-wide servers and every project's servers. Each
 * is shown with its widgets and edited by hand: move and resize on the grid, add widgets from
 * the catalog, a widget inspector, the raw JSON, Undo and Redo. Save writes the file; a
 * project's then shows in Saved in the repo until you add it to the config space and commit it
 * there (ADR 0044), an app dashboard stays on this
 * Mac and goes with Settings export.
 */
import {
  dashboardChange,
  safeLink,
  statesFor,
  type DashboardSpec,
  type McpState,
  type SourceFix,
} from '@strukt/shared/browser';
import {
  Button,
  DashboardGrid,
  Dialog,
  IconButton,
  Input,
  Menu,
  Segmented,
  ServiceLogo,
  Tooltip,
  Select,
} from '@strukt/ui-kit';
import { clsx } from 'clsx';
import {
  ArrowRightLeft,
  ChartColumn,
  CircleAlert,
  Copy,
  Download,
  Ellipsis,
  FileWarning,
  GitBranch,
  Pencil,
  Plus,
  Redo2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useWorkspace } from '../../data/workspace';
import { useUi, type Route } from '../../store';
import { openProjectSettings } from '../useProject';
import { useAddServer } from '../AddServerFlow';
import { useProjectMcp } from '../useProjectMcp';
import { ServerStatus } from '../../mcp/ServerStatus';
import { AddWidget } from '@strukt/ui-kit/builder';
import {
  blankSpec,
  compact,
  copySpec,
  copyTargets,
  dropUnusedSources,
  placeWidget,
  readSpecText,
  record,
  redo,
  serversOf,
  startHistory,
  undo,
  type Box,
  type History,
  type JsonProblem,
} from '@strukt/ui-kit/builder';
import { ControlsBar } from './ControlsBar';
import { EditGrid } from '@strukt/ui-kit/builder';
import { Inspector } from '@strukt/ui-kit/builder';
import { ConfigSpaceButton, useConfigChanged } from '../../projects/ConfigSpace';
import { useDashboardFiles } from './useDashboardFiles';
import { sameServer, serverKey, serverLabel, sourceServers, type ServerRef } from '@strukt/ui-kit/builder';
import { useDashboardResults, type DashboardScope } from './useDashboardResults';
import { useProjectDashboards } from './useProjectDashboards';
import { useScopeServers } from './useSources';
import { useBuilderRequest, type DashboardChatTarget } from './withAi';
import { DashboardBuilder, type BuilderTarget } from './Builder';
import type { SourceStatus, UnmarkedCall } from './useDashboardResults';
import type { DashboardFile, DashboardServer } from '@strukt/ui-kit/builder';
import {
  ConnectRepoDialog,
  DisconnectDialog,
  HomeChangeBar,
  HomeRepoAside,
  previewStage,
  ShareDialog,
  SpaceChangeBar,
  SpaceChangeDialog,
  useHomeRepo,
  useHomeRepoSync,
  useSpaceChanges,
  type ChangeSaved,
  type HomeChange,
} from './Sharing';
import { AppKitHost } from '../../kitHost';
import { dashboardStyles as styles } from '@strukt/ui-kit/builder';

/** Dashboard links leave through the app's external-link handling: the default browser. */
const openLink = (url: string) => {
  const safe = safeLink(url);
  if (safe) window.open(safe, '_blank', 'noopener,noreferrer');
};

const same = (a: DashboardSpec | null | undefined, b: DashboardSpec | null | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

function ago(ms: number | null, now: number): string {
  if (ms === null) return 'Not refreshed yet';
  const m = Math.round((now - ms) / 60_000);
  if (m < 1) return 'Updated just now';
  if (m < 60) return `Updated ${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `Updated ${h}h ago` : `Updated ${Math.round(h / 24)}d ago`;
}
const every = (r: string) => `every ${r.replace(/m$/, ' min').replace(/h$/, ' h')}`;

/** A server's logo in a header, its name (and project) on hover. */
function ServerBadges({ refs, servers }: { refs: ServerRef[]; servers: DashboardServer[] | null }) {
  if (!refs.length) return null;
  return (
    <span className={styles.srv}>
      {refs.map((ref) => {
        const label = serverLabel(servers, ref);
        const name = servers?.find((x) => x.id === ref.server)?.displayName ?? ref.server;
        return (
          <Tooltip key={serverKey(ref)} content={label}>
            <span className={styles.badge} aria-label={label} role="img">
              <ServiceLogo name={name} hints={[ref.server]} mcpServer={ref.server} size={18} decorative />
            </span>
          </Tooltip>
        );
      })}
    </span>
  );
}

const refOf = (s: { server: string; project?: string | undefined }): ServerRef =>
  s.project ? { server: s.server, project: s.project } : { server: s.server };

/** The servers a widget's rows come from, once per project. */
function widgetServers(spec: DashboardSpec, w: DashboardSpec['widgets'][number]): ServerRef[] {
  const d = 'data' in w ? w.data : undefined;
  if (!d) return [];
  const out = new Map<string, ServerRef>();
  for (const id of [d.source, d.join?.source, ...(d.merge ?? []).map((m) => m.source)]) {
    const s = id ? spec.sources[id] : undefined;
    if (s) out.set(serverKey(refOf(s)), refOf(s));
  }
  return [...out.values()];
}

/** "Servers in 2 projects and 1 app-wide", for an app dashboard in the list. */
function spanOf(refs: ServerRef[]): string {
  if (!refs.length) return 'No sources yet';
  const projects = new Set(refs.filter((r) => r.project).map((r) => r.project)).size;
  const app = refs.filter((r) => !r.project).length;
  const parts = [
    projects ? `${projects} project${projects === 1 ? '' : 's'}` : '',
    app ? `${app} app-wide` : '',
  ].filter(Boolean);
  return `Servers in ${parts.join(' and ')}`;
}

/** What differs between a project's dashboards and Home's: where files live and who to ask. */
function scopeWords(projectId: string | null) {
  if (projectId === null)
    return {
      file: (id: string) => `dashboards/${id}.json`,
      saved: (title: string, _id: string) => `Saved ${title} on this Mac`,
      newHint: 'A blank dashboard, saved on this Mac. Add widgets to it next.',
      renameHint: (id: string) => `Its file stays dashboards/${id}.json in Strukt’s data folder.`,
      deleteHint: (title: string, _path: string) =>
        `This deletes ${title} from this Mac. Settings files you exported keep their copy.`,
      ask: 'Ask Home',
      changeTip: 'Ask Home to change this dashboard',
      emptyText:
        'Start a blank one and add widgets from any project’s MCP servers or the ones added for the app, or ask Home: it reads the servers’ tools and asks what you want to see.',
      noServers: 'No MCP server is connected yet. Connect one, then add its widgets here.',
      listLabel: 'On this Mac',
      fixWhere: 'in Strukt’s data folder',
    };
  return {
    file: (id: string) => `.strukt/dashboards/${id}.json`,
    saved: (_title: string, id: string) => `Saved .strukt/dashboards/${id}.json`,
    newHint: 'A blank dashboard in .strukt/dashboards/. Add widgets to it next.',
    renameHint: (id: string) => `Its file stays .strukt/dashboards/${id}.json.`,
    deleteHint: (_title: string, path: string) =>
      `This deletes ${path}. Until it’s committed, Saved in the repo shows it as removed.`,
    ask: 'Ask in the project chat',
    changeTip: 'Ask the project chat to change this dashboard',
    emptyText:
      'Start a blank one and add widgets from the project’s MCP servers, or ask the chat: it reads a server’s tools and asks what you want to see.',
    noServers: 'No MCP server reaches this project yet. Connect one, then add its widgets here.',
    listLabel: 'Dashboards',
    fixWhere: 'in the repo',
  };
}

/** Settings › Advanced, where Export carries app dashboards to another Mac. */
function openExport() {
  const ui = useUi.getState();
  ui.setSettingsSection('advanced');
  ui.go({ view: 'settings' });
}

type Pending = { kind: 'route'; route: Route } | { kind: 'open'; id: string } | { kind: 'cancel' };
interface Toast {
  text: string;
  undo?: boolean;
  repo?: boolean;
  /** A space the change went into: the toast offers to open it. */
  space?: string;
}

/** A shared Home change, in a few words for the list. */
const changeWords = (c: HomeChange) =>
  c.state === 'in_review'
    ? `In review, PR #${c.pr?.number}`
    : c.state === 'conflict'
      ? 'Changed on main too'
      : c.state === 'closed'
        ? 'PR closed'
        : c.state === 'failed'
          ? 'Not shared, try again'
          : 'Only on this Mac';

/** The project page's Dashboards tab. */
export function ProjectDashboards({ projectId }: { projectId: string }) {
  return <Dashboards scope={{ projectId }} />;
}

const APP: DashboardScope = { app: true };
/** The dashboard another screen asked to open here, once. */
const opening = (projectId: string | null) => useDashboardFiles.getState().takeOpening(projectId);
const openLater = (projectId: string, id: string) => useDashboardFiles.getState().openNext(projectId, id);
/** The builder left open in each Dashboards tab: leaving the tab and coming back keeps it open. */
const openBuilders = new Map<string, BuilderTarget>();
/** Home's Dashboards: the app's own, then every project's (D18.9). */
export function AppDashboards() {
  return <Dashboards scope={APP} />;
}

export function Dashboards(props: Parameters<typeof DashboardsInner>[0]) {
  return (
    <AppKitHost>
      <DashboardsInner {...props} />
    </AppKitHost>
  );
}

function DashboardsInner({ scope }: { scope: DashboardScope }) {
  const projectId = 'projectId' in scope ? scope.projectId : null;
  const app = projectId === null;
  const words = scopeWords(projectId);
  const { files, error, load, save, remove, isFor, copy } = useDashboardFiles();
  const projects = useWorkspace((s) => s.projects);
  const go = useUi((s) => s.go);
  const setLeaveGuard = useUi((s) => s.setLeaveGuard);
  const servers = useScopeServers(scope);
  const inProjects = useProjectDashboards(app);
  const [openId, setOpenId] = useState<string | null>(
    () => opening(projectId) ?? openBuilders.get(projectId ?? '')?.dashboardId ?? null,
  );
  const [history, setHistory] = useState<History | null>(null);
  const [preview, setPreview] = useState<DashboardSpec | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<'layout' | 'json'>('layout');
  // The dashboard builder, inside this tab (D18.7).
  const [builder, showBuilder] = useState<BuilderTarget | null>(
    () => openBuilders.get(projectId ?? '') ?? null,
  );
  const setBuilder = useCallback(
    (target: BuilderTarget | null) => {
      if (target) openBuilders.set(projectId ?? '', target);
      else openBuilders.delete(projectId ?? '');
      showBuilder(target);
    },
    [projectId],
  );
  const openBuilder = (t: DashboardChatTarget & { title?: string } = {}) =>
    setBuilder({ ...t, nonce: Date.now() });
  const request = useBuilderRequest((s) => s.request);
  useEffect(() => {
    if (!request || request.projectId !== projectId) return;
    const r = useBuilderRequest.getState().take(projectId);
    if (!r) return;
    // Opened from another screen (Connections, the overview, Home): open it here once.
    // Taken already, so the open must not be cancelled when the request clears.
    setTimeout(() =>
      setBuilder({
        nonce: r.nonce,
        ...(r.serverId ? { serverId: r.serverId } : {}),
        ...(r.dashboardId ? { dashboardId: r.dashboardId } : {}),
      }),
    );
  }, [request, projectId, setBuilder]);
  const [ask, setAsk] = useState<null | 'new' | 'rename' | 'delete' | 'add' | 'approve' | 'copy' | 'allow'>(
    null,
  );
  const [pending, setPending] = useState<Pending | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [now, setNow] = useState(Date.now);
  // Sharing (ADR 0032): a project's changes waiting in spaces, Home's shared repo.
  const { changes: spaceChanges, reload: reloadChanges } = useSpaceChanges(projectId);
  const spaces = useWorkspace((s) => s.spaces);
  const onRepoMoved = useCallback(() => void load(null), [load]);
  const repo = useHomeRepoSync(app, onRepoMoved);
  const shared = app && Boolean(repo?.connected);
  const [spaceAsk, setSpaceAsk] = useState<{ spec: DashboardSpec; what: string[] } | null>(null);
  const [shareAsk, setShareAsk] = useState<string | null>(null);
  const [repoAsk, setRepoAsk] = useState<'connect' | 'disconnect' | null>(null);

  useEffect(() => {
    void load(projectId);
  }, [projectId, load]);
  // Edited in the config space (by hand or its agent): read the files again.
  useConfigChanged(projectId, () => void load(projectId));
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const list = files && isFor(projectId) ? files : null;
  const file: DashboardFile | null = list?.find((f) => f.id === openId) ?? list?.[0] ?? null;
  const spec = file?.spec ?? null;
  const spaceChange = (!app && spaceChanges.find((c) => c.dashboardId === file?.id)) || null;
  const homeChange = (shared && repo?.changes.find((c) => c.dashboardId === file?.id)) || null;
  /** What editing starts from: the version waiting in a space, else the file. */
  const editBase = spaceChange?.spec ?? spec;
  const editing = history !== null;
  const draft = editing ? (preview ?? history.present) : spec;
  const dirty = editing && !same(history.present, editBase);
  const {
    results,
    sources,
    offline,
    updatedAt,
    refresh,
    refreshing,
    approve,
    unmarkedCall,
    allowUnmarked,
    testSource,
    reload,
    controls,
    setView: setBar,
  } = useDashboardResults(scope, file?.spec ? file.id : null, file?.spec ?? null);
  const waiting = sources.filter((s) => s.state === 'needs_approval' || s.state === 'changed');

  // ---- the servers it reads: the same state, reason and fix as Connections ----
  const projectName = projects.find((p) => p.id === projectId)?.name ?? 'this project';
  const { mcp, reload: reloadMcp } = useProjectMcp(projectId);
  const statesOf = (s: DashboardSpec | null): McpState[] =>
    s && mcp
      ? [
          ...statesFor(
            serversOf(s),
            mcp.servers,
            mcp.pending.map((p) => ({ key: p.key, displayName: p.displayName, reason: p.reason })),
            { projectName },
          ).values(),
        ]
      : [];
  const blocked = statesOf(spec).filter((x) => !x.ready);
  const addFlow = useAddServer(projectId, projectName, mcp?.pending ?? [], () => {
    reloadMcp();
    void reload();
  });
  const unmarked = sources.filter((s) => s.state === 'unmarked');

  // ---- leaving with unsaved changes ----
  useEffect(() => {
    if (!dirty) return setLeaveGuard(null);
    setLeaveGuard((route) => {
      setPending({ kind: 'route', route });
      return false;
    });
    const unload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('beforeunload', unload);
      setLeaveGuard(null);
    };
  }, [dirty, setLeaveGuard]);

  const stopEditing = () => {
    setHistory(null);
    setPreview(null);
    setSelected(null);
    setView('layout');
    setSaveError(null);
  };

  const runPending = (p: Pending) => {
    stopEditing();
    setLeaveGuard(null);
    if (p.kind === 'route') go(p.route);
    else if (p.kind === 'open') setOpenId(p.id);
  };

  const openDashboard = (id: string) => {
    if (id === file?.id) return;
    if (dirty) return setPending({ kind: 'open', id });
    stopEditing();
    setOpenId(id);
  };

  // ---- editing ----
  const commit = (next: DashboardSpec, key: string | null = null) => {
    setHistory((h) => (h ? record(h, next, key) : h));
    setPreview(null);
  };

  /**
   * A structural change to a committed project dashboard, or one whose change already waits in
   * a space, asks where it goes instead of being written in the main checkout (ADR 0032).
   */
  const needsSpace = (next: DashboardSpec): boolean => {
    if (app || !file?.committed || !spec) return false;
    if (spaceChange) return true;
    return dashboardChange(spec, next).kind === 'structural';
  };
  /** After a change to a shared Home dashboard: the card that asks before it goes in a PR. */
  const askToShare = async (next: DashboardSpec | null, id: string, title: string) => {
    if (!shared) return;
    previewStage(next, id, title);
    await useHomeRepo.getState().load();
    if (useHomeRepo.getState().status?.changes.some((c) => c.dashboardId === id)) setShareAsk(id);
  };
  const putInSpace = (saved: ChangeSaved) => {
    setSpaceAsk(null);
    stopEditing();
    void reloadChanges();
    void load(projectId);
    if (saved.to === 'space' && saved.space)
      setToast({ text: `Put the change in ${saved.space.title}, not committed yet`, space: saved.space.id });
    else setToast({ text: words.saved(saved.spec.title, saved.spec.id), repo: true });
  };

  const doSave = async (): Promise<boolean> => {
    if (!history) return true;
    const next = dropUnusedSources(history.present);
    if (needsSpace(next)) {
      setSpaceAsk({ spec: next, what: dashboardChange(spec, next).what });
      return false;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await save(projectId, next);
      stopEditing();
      void reload();
      setToast({ text: words.saved(saved.title, saved.id), repo: !app });
      void askToShare(saved, saved.id, saved.title);
      return true;
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Undo and Redo from the keyboard while editing (not inside a field, which has its own).
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]') || t.isContentEditable))
        return;
      e.preventDefault();
      setHistory((h) => (h ? (e.shiftKey ? redo(h) : undo(h)) : h));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(t);
  }, [toast]);

  const place = (id: string, to: Partial<Box>, done: boolean) => {
    if (!history) return;
    const next = placeWidget(history.present, id, to);
    if (!done) return setPreview(next ?? history.present);
    setPreview(null);
    if (!next) return;
    commit(next);
    const w = next.widgets.find((x) => x.id === id)!;
    setAnnounce(
      `Column ${w.x + 1}, row ${w.y + 1}, ${w.w} columns wide, ${w.h} row${w.h > 1 ? 's' : ''} tall`,
    );
  };

  const removeWidget = (id: string) => {
    if (!history) return;
    const w = history.present.widgets.find((x) => x.id === id);
    commit({ ...history.present, widgets: history.present.widgets.filter((x) => x.id !== id) });
    setSelected(null);
    const name = w ? ('label' in w.props && w.props.label ? w.props.label : w.id) : id;
    setToast({ text: `Removed ${name}`, undo: true });
  };

  const selectedWidget = editing ? (history.present.widgets.find((w) => w.id === selected) ?? null) : null;

  // ---- list actions ----
  const taken = useMemo(() => (list ?? []).map((f) => f.id), [list]);
  const createBlank = async (title: string) => {
    const created = await save(projectId, blankSpec(title, taken), true);
    stopEditing();
    setOpenId(created.id);
    setHistory(startHistory(created));
  };
  const duplicate = async () => {
    if (!spec) return;
    const copy = await save(projectId, copySpec(spec, taken), true);
    setOpenId(copy.id);
    setToast({ text: `Made ${copy.title}` });
    void askToShare(copy, copy.id, copy.title);
  };

  // ---- render ----
  /** Where servers are connected: the project’s Connections, or Settings › Connections. */
  const openConnections = () => {
    if (projectId !== null) return go({ project: projectId, tab: 'connections' });
    useUi.getState().setSettingsSection('connections');
    go({ view: 'settings' });
  };
  /** A widget's fix: the same action as the header's or the banner's. */
  const runFix = (fix: SourceFix) => {
    if (fix === 'refresh') return void refresh?.();
    if (fix === 'connections') return openConnections();
    if (fix === 'review-calls') return setAsk('approve');
    if (fix === 'review-call') return setAsk('allow');
    if (fix === 'change' && spec) return openBuilder({ dashboardId: spec.id, title: spec.title });
    if (fix === 'connect') {
      // The banner under the header holds Review and add or Add server.
      const first = document.querySelector<HTMLButtonElement>(
        '[aria-label="Servers this dashboard needs"] button',
      );
      first?.focus();
      first?.click();
    }
  };
  const openInProject = (pid: string, id: string) => {
    openLater(pid, id);
    go({ project: pid, tab: 'dashboards' });
  };
  const aside = (
    <aside className={styles.dl} aria-label="Dashboards">
      {app ? (
        <>
          <HomeRepoAside
            onConnect={() => setRepoAsk('connect')}
            onDisconnect={() => setRepoAsk('disconnect')}
          />
          <div className={styles.dlsep} role="separator" />
        </>
      ) : null}
      <span className={styles.lbl}>{shared ? 'Shared with your team' : words.listLabel}</span>
      {(list ?? []).map((f) => (
        <button
          key={f.id}
          type="button"
          className={clsx(styles.dli, f.id === file?.id && styles.on)}
          aria-current={f.id === file?.id ? 'page' : undefined}
          onClick={() => openDashboard(f.id)}
        >
          {f.spec ? <ChartColumn size={16} aria-hidden /> : <FileWarning size={16} aria-hidden />}
          <span>
            <b>{f.title}</b>
            <small>
              {!f.spec
                ? 'Can’t be read'
                : shared && repo?.changes.find((c) => c.dashboardId === f.id)
                  ? changeWords(repo.changes.find((c) => c.dashboardId === f.id)!)
                  : !app && spaceChanges.some((c) => c.dashboardId === f.id)
                    ? `Change in ${spaceChanges.find((c) => c.dashboardId === f.id)!.spaceTitle}`
                    : statesOf(f.spec).find((x) => !x.ready && x.fix?.kind.startsWith('add'))
                      ? statesOf(f.spec).find((x) => !x.ready && x.fix?.kind.startsWith('add'))!.label
                      : app
                        ? spanOf(sourceServers(f.spec))
                        : serversOf(f.spec)
                            .map((s) => servers?.find((x) => x.id === s)?.displayName ?? s)
                            .join(', ') || 'No sources yet'}
            </small>
          </span>
        </button>
      ))}
      <button type="button" className={clsx(styles.dli, styles.add)} onClick={() => openBuilder()}>
        <Sparkles size={16} aria-hidden />
        <span>
          <b>New dashboard</b>
          <small>Picked from what your servers can show</small>
        </span>
      </button>
      <button type="button" className={clsx(styles.dli, styles.add)} onClick={() => setAsk('new')}>
        <Plus size={16} aria-hidden />
        <span>
          <b>Blank dashboard</b>
          <small>Build it by hand</small>
        </span>
      </button>
      {app && inProjects?.length ? (
        <>
          <div className={styles.dlsep} role="separator" />
          <span className={styles.lbl}>In projects</span>
          {inProjects.map((d) => (
            <button
              key={`${d.projectId}/${d.id}`}
              type="button"
              className={styles.dli}
              onClick={() => openInProject(d.projectId, d.id)}
            >
              <ChartColumn size={16} aria-hidden />
              <span>
                <b>{d.title}</b>
                <small>{d.projectName}</small>
              </span>
            </button>
          ))}
        </>
      ) : null}
    </aside>
  );

  let main;
  if (!list) {
    main = (
      <div className={styles.main}>
        <p className={styles.state}>{error ?? 'Reading the dashboards…'}</p>
      </div>
    );
  } else if (!file) {
    main = (
      <div className={styles.main}>
        <div className={styles.empty}>
          <ChartColumn size={22} aria-hidden />
          <b>No dashboards yet</b>
          <span>{words.emptyText}</span>
          <div className={styles.emptyActs}>
            <Button variant="primary" icon={<Sparkles size={14} />} onClick={() => openBuilder()}>
              New dashboard
            </Button>
            <Button icon={<Plus size={14} />} onClick={() => setAsk('new')}>
              Blank dashboard
            </Button>
            <Button variant="ghost" onClick={openConnections}>
              Open Connections
            </Button>
          </div>
        </div>
      </div>
    );
  } else if (!spec) {
    main = (
      <div className={styles.main}>
        <div className={styles.dh}>
          <h3>{file.title}</h3>
          <div className={styles.r}>
            <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => setAsk('delete')}>
              Delete file
            </Button>
          </div>
        </div>
        <div className={styles.empty}>
          <FileWarning size={22} aria-hidden />
          <b>This dashboard can’t be read</b>
          <span>
            <code>{words.file(file.id)}</code>: {file.problem ?? 'not a valid dashboard.'} Fix the file{' '}
            {words.fixWhere}, or delete it.
          </span>
        </div>
      </div>
    );
  } else {
    const shown = draft!;
    const calls = Object.keys(spec.sources).length;
    const withAi = Object.values(spec.sources).some((s) => s.read.from === 'model');
    main = (
      <div className={clsx(styles.main, editing && styles.editing)}>
        <div className={styles.dh}>
          <h3>{shown.title}</h3>
          <ServerBadges refs={sourceServers(shown)} servers={servers} />
          {editing ? (
            dirty ? (
              <span className={styles.unsaved}>Unsaved changes</span>
            ) : (
              <span className={styles.mut}>Editing</span>
            )
          ) : (
            <span className={styles.mut}>
              {offline ? 'Offline, showing the last values' : ago(updatedAt, now)}, {every(spec.refresh)},{' '}
              {calls} call{calls === 1 ? '' : 's'},{' '}
              {withAi ? 'AI reads a result only when it changes' : 'no AI'}
            </span>
          )}
          <div className={styles.r}>
            {editing ? (
              <>
                <IconButton
                  label="Undo"
                  shortcut="⌘Z"
                  icon={<Undo2 size={14} />}
                  disabled={!history.past.length}
                  onClick={() => setHistory(undo(history))}
                />
                <IconButton
                  label="Redo"
                  shortcut="⇧⌘Z"
                  icon={<Redo2 size={14} />}
                  disabled={!history.future.length}
                  onClick={() => setHistory(redo(history))}
                />
                <Segmented
                  label="Edit view"
                  value={view}
                  onChange={setView}
                  options={[
                    { value: 'layout', label: 'Layout' },
                    { value: 'json', label: 'View JSON' },
                  ]}
                />
                <Tooltip content="Add widget">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Plus size={14} />}
                    aria-label="Add widget"
                    onClick={() => setAsk('add')}
                  >
                    <span className={styles.bl}>Add widget</span>
                  </Button>
                </Tooltip>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => (dirty ? setPending({ kind: 'cancel' }) : stopEditing())}
                >
                  Cancel
                </Button>
                <Button size="sm" variant="primary" loading={saving} onClick={() => void doSave()}>
                  Save
                </Button>
              </>
            ) : (
              <>
                {refresh ? (
                  <Tooltip content="Refresh now">
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<RefreshCw size={14} />}
                      loading={refreshing}
                      aria-label="Refresh"
                      onClick={() => void refresh()}
                    >
                      <span className={styles.bl}>Refresh</span>
                    </Button>
                  </Tooltip>
                ) : null}
                <Tooltip content={words.changeTip}>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Sparkles size={14} />}
                    aria-label="Change with AI"
                    onClick={() => openBuilder({ dashboardId: spec.id, title: spec.title })}
                  >
                    <span className={styles.bl}>Change with AI</span>
                  </Button>
                </Tooltip>
                <Tooltip content="Move, resize and change widgets">
                  <Button
                    size="sm"
                    icon={<Pencil size={14} />}
                    aria-label="Edit"
                    onClick={() => {
                      setHistory(startHistory(editBase ?? spec));
                      setSelected(null);
                    }}
                  >
                    <span className={styles.bl}>Edit</span>
                  </Button>
                </Tooltip>
                {projectId === null ? (
                  <Tooltip content="App dashboards are saved on this Mac and go with Settings › Advanced › Export">
                    <Button size="sm" icon={<Download size={14} />} aria-label="Export" onClick={openExport}>
                      <span className={styles.bl}>Export</span>
                    </Button>
                  </Tooltip>
                ) : (
                  // Its file changed on this Mac: Add to (or Start) the config space (ADR 0044).
                  <ConfigSpaceButton
                    projectId={projectId}
                    paths={[`dashboards/${spec.id}.json`]}
                    size="sm"
                    icon={<GitBranch size={14} />}
                    label={(text) => <span className={styles.bl}>{text}</span>}
                    fallback={
                      <Tooltip content="See .strukt/ and the config space in Saved in the repo">
                        <Button
                          size="sm"
                          icon={<GitBranch size={14} />}
                          aria-label="Saved in the repo"
                          onClick={() => openProjectSettings(projectId, 'repo')}
                        >
                          <span className={styles.bl}>Saved in the repo</span>
                        </Button>
                      </Tooltip>
                    }
                  />
                )}
                <Menu
                  align="end"
                  trigger={
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Ellipsis size={14} />}
                      aria-label="More for this dashboard"
                    />
                  }
                  items={[
                    { label: 'Rename', icon: <Pencil size={14} />, onSelect: () => setAsk('rename') },
                    { label: 'Duplicate', icon: <Copy size={14} />, onSelect: () => void duplicate() },
                    {
                      label: app ? 'Copy to a project' : 'Copy to Home',
                      icon: <ArrowRightLeft size={14} />,
                      onSelect: () => setAsk('copy'),
                    },
                    {
                      label: 'Delete',
                      icon: <Trash2 size={14} />,
                      onSelect: () => setAsk('delete'),
                      separatorBefore: true,
                    },
                  ]}
                />
              </>
            )}
          </div>
        </div>
        {!editing ? <ControlsBar controls={controls} onChange={setBar} /> : null}
        {!editing && spaceChange && projectId !== null ? <SpaceChangeBar change={spaceChange} /> : null}
        {!editing && homeChange ? (
          <HomeChangeBar change={homeChange} onShare={() => setShareAsk(homeChange.dashboardId)} />
        ) : null}
        {!editing && blocked.length ? (
          <div className={styles.needs} aria-label="Servers this dashboard needs">
            {blocked.map((st) => (
              <div key={st.id} className={styles.need} role="status">
                <b>
                  {st.fix?.kind.startsWith('add')
                    ? `Connect ${st.displayName} to view this dashboard.`
                    : `${st.displayName}: ${st.label}`}
                </b>
                <ServerStatus
                  state={st}
                  badge={false}
                  oauth={mcp?.servers.find((x) => x.id === st.id)?.oauth ?? false}
                  handlers={{
                    ...(projectId ? { projectId } : {}),
                    onRepo: addFlow.openRepo,
                    onAdd: (search) => void addFlow.openAdd(search),
                    onSettings: openConnections,
                    onChanged: () => {
                      reloadMcp();
                      void reload();
                    },
                  }}
                />
              </div>
            ))}
            {addFlow.error ? (
              <p className={styles.needErr} role="alert">
                {addFlow.error}
              </p>
            ) : null}
          </div>
        ) : null}
        {!editing && waiting.length && approve ? (
          <div className={styles.approve} role="status">
            <ShieldCheck size={14} aria-hidden />
            <span>
              {waiting.length === 1 ? '1 call waits' : `${waiting.length} calls wait`} for you to confirm{' '}
              {waiting.length === 1 ? 'it' : 'them'} before this dashboard refreshes
              {waiting.some((w) => w.state === 'changed') ? '; some changed since you confirmed them' : ''}.
            </span>
            <Button size="sm" onClick={() => setAsk('approve')}>
              Review the calls
            </Button>
          </div>
        ) : null}
        {!editing && unmarked.length && unmarkedCall ? (
          <div className={styles.approve} role="status">
            <ShieldAlert size={14} aria-hidden />
            <span>
              {unmarked.length === 1
                ? `${unmarked[0]!.tool ?? unmarked[0]!.id} isn’t marked read-only, so it refreshes only if you allow its exact call.`
                : `${unmarked.length} calls use tools that aren’t marked read-only. Each refreshes only if you allow it.`}
            </span>
            <Button size="sm" onClick={() => setAsk('allow')}>
              Review the call
            </Button>
          </div>
        ) : null}
        {saveError ? (
          <div className={styles.banner} role="alert">
            <CircleAlert size={14} aria-hidden /> Not saved: {saveError}
          </div>
        ) : null}
        <div className={styles.wrap}>
          {editing && view === 'json' ? (
            <JsonView
              spec={history.present}
              path={words.file(history.present.id)}
              onSpec={(s) => commit(s, 'json')}
            />
          ) : (
            <div className={styles.scroll}>
              {app && !editing ? <SourceChips spec={shown} servers={servers} /> : null}
              {shown.widgets.length === 0 ? (
                <div className={styles.empty}>
                  <ChartColumn size={22} aria-hidden />
                  <b>No widgets yet</b>
                  <span>Add one from the component catalog.</span>
                  {editing ? (
                    <Button variant="primary" icon={<Plus size={14} />} onClick={() => setAsk('add')}>
                      Add widget
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      icon={<Pencil size={14} />}
                      onClick={() => setHistory(startHistory(spec))}
                    >
                      Edit
                    </Button>
                  )}
                </div>
              ) : editing ? (
                <EditGrid
                  widgets={shown.widgets}
                  results={results}
                  selected={selected}
                  onSelect={setSelected}
                  onPlace={place}
                  onCancelDrag={() => setPreview(null)}
                  badges={(w) => <ServerBadges refs={widgetServers(shown, w)} servers={servers} />}
                />
              ) : (
                <DashboardGrid
                  widgets={spec.widgets}
                  results={results}
                  onOpenLink={openLink}
                  onFix={runFix}
                  aside={(w) => <ServerBadges refs={widgetServers(spec, w)} servers={servers} />}
                />
              )}
              {editing && shown.widgets.length > 1 && view === 'layout' ? (
                <div className={styles.tidy}>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const next = { ...history.present, widgets: compact(history.present.widgets) };
                      if (!same(next, history.present)) commit(next);
                    }}
                  >
                    Close the gaps
                  </Button>
                </div>
              ) : null}
            </div>
          )}
          {editing && view === 'layout' && selectedWidget ? (
            <Inspector
              key={selectedWidget.id}
              spec={history.present}
              widget={selectedWidget}
              servers={servers}
              onChange={commit}
              onRemove={() => removeWidget(selectedWidget.id)}
              onClose={() => setSelected(null)}
              testSource={testSource}
            />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={clsx(styles.tab, editing && selectedWidget && styles.tabInspecting)}>
      {aside}
      {main}
      {addFlow.dialog}
      {builder ? (
        <DashboardBuilder
          key={builder.nonce}
          projectId={projectId}
          target={builder}
          onClose={() => setBuilder(null)}
          onBuilt={(id, built) => {
            void load(projectId).then(() => openDashboard(id));
            void reload();
            void reloadChanges();
            if (built?.space)
              setToast({
                text: `Put the change in ${built.space.title}, not committed yet`,
                space: built.space.id,
              });
            void askToShare(null, id, built?.title ?? id);
          }}
        />
      ) : null}
      <span className={styles.sr} aria-live="polite">
        {announce}
      </span>
      {toast ? (
        <div className={styles.toast} role="status">
          <span>{toast.text}</span>
          {toast.undo && history ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setHistory(undo(history));
                setToast(null);
              }}
            >
              Undo
            </Button>
          ) : null}
          {toast.space ? (
            <Button size="sm" variant="ghost" onClick={() => go({ space: toast.space! })}>
              Open the space
            </Button>
          ) : null}
          {toast.repo && projectId !== null ? (
            <Button size="sm" variant="ghost" onClick={() => openProjectSettings(projectId, 'repo')}>
              Open Saved in the repo
            </Button>
          ) : null}
        </div>
      ) : null}

      <NameDialog
        open={ask === 'new'}
        title="New dashboard"
        description={words.newHint}
        confirm="Create"
        initial=""
        onClose={() => setAsk(null)}
        onSubmit={async (title) => {
          await createBlank(title);
          setAsk(null);
        }}
      />
      {spec ? (
        <NameDialog
          open={ask === 'rename'}
          title="Rename dashboard"
          description={words.renameHint(spec.id)}
          confirm="Rename"
          initial={spec.title}
          onClose={() => setAsk(null)}
          onSubmit={async (title) => {
            // A dashboard whose change waits in a space is renamed there too.
            if (spaceChange) {
              setAsk(null);
              setSpaceAsk({ spec: { ...(editBase ?? spec), title }, what: [`renames it ${title}`] });
              return;
            }
            const saved = await save(projectId, { ...spec, title });
            setAsk(null);
            void askToShare(saved, saved.id, saved.title);
          }}
        />
      ) : null}
      {file ? (
        <DeleteDialog
          open={ask === 'delete'}
          title={file.title}
          description={words.deleteHint(file.title, words.file(file.id))}
          onClose={() => setAsk(null)}
          onDelete={async () => {
            await remove(projectId, file.id);
            stopEditing();
            setOpenId(null);
            setAsk(null);
            setToast({ text: `Deleted ${file.title}`, repo: !app });
            void askToShare(null, file.id, file.title);
          }}
        />
      ) : null}
      {spec ? (
        <CopyDialog
          open={ask === 'copy'}
          spec={spec}
          from={projectId}
          projects={projects}
          onClose={() => setAsk(null)}
          onCopy={async (to) => {
            const r = await copy(projectId, to, spec.id);
            setAsk(null);
            const where = to === null ? 'Home' : (projects.find((p) => p.id === to)?.name ?? 'the project');
            setToast({ text: `Copied ${r.title} to ${where} as ${r.path}` });
          }}
        />
      ) : null}
      {spec && unmarkedCall && allowUnmarked && unmarked[0] ? (
        <AllowDialog
          open={ask === 'allow'}
          sourceId={unmarked[0].id}
          servers={servers}
          load={unmarkedCall}
          onClose={() => setAsk(null)}
          onAllow={async (sourceId, hash, tool) => {
            await allowUnmarked(sourceId, hash);
            setAsk(null);
            setToast({ text: `Allowed this call of ${tool}. A change to it asks again.` });
          }}
        />
      ) : null}
      {spec && approve ? (
        <ApproveDialog
          open={ask === 'approve'}
          spec={spec}
          waiting={waiting}
          servers={servers}
          onClose={() => setAsk(null)}
          onApprove={async () => {
            const r = await approve();
            setAsk(null);
            setToast({
              text: r.refused.length
                ? `Confirmed ${r.approved.length}; left out ${r.refused.map((x) => `${x.source} (${x.reason})`).join(', ')}`
                : `Confirmed ${r.approved.length} call${r.approved.length === 1 ? '' : 's'}. It refreshes on its own now.`,
            });
          }}
        />
      ) : null}
      {editing ? (
        <AddWidget
          open={ask === 'add'}
          onOpenChange={(o) => setAsk(o ? 'add' : null)}
          spec={history.present}
          servers={servers}
          noServers={words.noServers}
          onConnect={() => {
            setAsk(null);
            openConnections();
          }}
          onAdd={(next, id) => {
            commit(next);
            setView('layout');
            setSelected(id);
          }}
        />
      ) : null}
      {projectId !== null ? (
        <SpaceChangeDialog
          open={spaceAsk !== null}
          projectId={projectId}
          spec={spaceAsk?.spec ?? null}
          what={spaceAsk?.what ?? []}
          current={spaceChange}
          spaces={spaces
            .filter((s) => s.projectId === projectId && !['archived', 'done', 'merged'].includes(s.status))
            .map((s) => ({ id: s.id, title: s.title, branch: s.branch }))}
          onClose={() => setSpaceAsk(null)}
          onSaved={putInSpace}
        />
      ) : null}
      {app ? (
        <>
          <ShareDialog
            open={shareAsk !== null}
            change={repo?.changes.find((c) => c.dashboardId === shareAsk) ?? null}
            onClose={() => setShareAsk(null)}
          />
          <ConnectRepoDialog
            open={repoAsk === 'connect'}
            localCount={repo?.connected ? 0 : (list ?? []).filter((f) => f.spec).length}
            onClose={() => setRepoAsk(null)}
            onConnected={() => {
              setRepoAsk(null);
              void load(null);
              void reload();
            }}
          />
          <DisconnectDialog
            open={repoAsk === 'disconnect'}
            onClose={() => {
              setRepoAsk(null);
              void load(null);
            }}
          />
        </>
      ) : null}
      <Dialog
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        title="Leave without saving?"
        description={`${draft?.title ?? 'This dashboard'} has changes that aren’t saved.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPending(null)}>
              Keep editing
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const p = pending!;
                setPending(null);
                runPending(p);
              }}
            >
              Discard changes
            </Button>
            <Button
              variant="primary"
              loading={saving}
              onClick={async () => {
                const p = pending!;
                setPending(null);
                if (await doSave()) runPending(p);
              }}
            >
              Save and leave
            </Button>
          </>
        }
      />
    </div>
  );
}

/** An app dashboard's servers, each with its project or "app-wide" (the mock's Sources row). */
function SourceChips({ spec, servers }: { spec: DashboardSpec; servers: DashboardServer[] | null }) {
  const refs = sourceServers(spec);
  if (!refs.length) return null;
  return (
    <div className={styles.srcs} role="group" aria-label="Sources">
      <span className={styles.lbl}>Sources</span>
      {refs.map((ref) => {
        const s = servers?.find((x) => sameServer(x, ref));
        const name = s?.displayName ?? servers?.find((x) => x.id === ref.server)?.displayName ?? ref.server;
        return (
          <span key={serverKey(ref)} className={styles.chip}>
            <ServiceLogo name={name} hints={[ref.server]} mcpServer={ref.server} size={18} decorative />
            <span>{name}</span>
            <small>{ref.project ? `in ${s?.projectName ?? ref.project}` : 'app-wide'}</small>
          </span>
        );
      })}
    </div>
  );
}

/** The spec as JSON: every valid edit applies at once; problems show under the text. */
function JsonView({
  spec,
  path,
  onSpec,
}: {
  spec: DashboardSpec;
  path: string;
  onSpec: (spec: DashboardSpec) => void;
}) {
  const id = useId();
  const show = (s: DashboardSpec) => JSON.stringify(s, null, 2);
  const [text, setText] = useState(() => show(spec));
  const [problems, setProblems] = useState<JsonProblem[]>([]);
  // The spec this box last showed or applied. Undo and Redo change it from outside: show it.
  const [applied, setApplied] = useState(spec);
  if (spec !== applied) {
    setApplied(spec);
    setText(show(spec));
    setProblems([]);
  }
  return (
    <div className={styles.json}>
      <label htmlFor={id} className={styles.lbl}>
        {path}
      </label>
      <textarea
        id={id}
        className={styles.jsonText}
        value={text}
        spellCheck={false}
        aria-invalid={problems.length ? true : undefined}
        aria-describedby={problems.length ? `${id}-problems` : undefined}
        onChange={(e) => {
          setText(e.target.value);
          const r = readSpecText(e.target.value, spec.id);
          setProblems(r.problems);
          if (r.spec) {
            setApplied(r.spec);
            onSpec(r.spec);
          }
        }}
      />
      {problems.length ? (
        <ul id={`${id}-problems`} className={styles.problems} role="alert" aria-label="Problems in the JSON">
          {problems.map((p, i) => (
            <li key={i}>
              <b>{p.where}</b> {p.message}
            </li>
          ))}
        </ul>
      ) : (
        <span className={styles.fhint}>Valid. Changes apply to the layout as you type.</span>
      )}
    </div>
  );
}

function NameDialog({
  open,
  title,
  description,
  confirm,
  initial,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  description: string;
  confirm: string;
  initial: string;
  onClose: () => void;
  onSubmit: (title: string) => Promise<void>;
}) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Each time it opens, it starts from the current name.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setValue(initial);
      setErr(null);
    }
  }
  const submit = async () => {
    const t = value.trim();
    if (!t) return setErr('Give it a name.');
    if (t.length > 80) return setErr('Keep the name to 80 characters.');
    setBusy(true);
    try {
      await onSubmit(t);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>
            {confirm}
          </Button>
        </>
      }
    >
      <form
        className={styles.if}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label htmlFor={id}>Name</label>
        <Input
          id={id}
          value={value}
          autoFocus
          placeholder="Release health"
          aria-invalid={err ? true : undefined}
          onChange={(e) => setValue(e.target.value)}
        />
        {err ? (
          <span className={styles.ferr} role="alert">
            {err}
          </span>
        ) : null}
      </form>
    </Dialog>
  );
}

function DeleteDialog({
  open,
  title,
  description,
  onClose,
  onDelete,
}: {
  open: boolean;
  title: string;
  description: string;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Delete ${title}?`}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep it
          </Button>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                await onDelete();
              } catch (e) {
                setErr(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Delete dashboard
          </Button>
        </>
      }
    >
      {err ? (
        <span className={styles.ferr} role="alert">
          {err}
        </span>
      ) : null}
    </Dialog>
  );
}

/** Copy a dashboard into Home, or one of Home's into a project. Its calls wait to be confirmed there. */
function CopyDialog({
  open,
  spec,
  from,
  projects,
  onClose,
  onCopy,
}: {
  open: boolean;
  spec: DashboardSpec;
  from: string | null;
  projects: { id: string; name: string }[];
  onClose: () => void;
  onCopy: (to: string | null) => Promise<void>;
}) {
  const id = useId();
  const toProject = from === null;
  const targets = toProject ? copyTargets(spec, projects) : [];
  const [to, setTo] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setTo(targets[0] ?? '');
      setErr(null);
    }
  }
  const fromName = projects.find((p) => p.id === from)?.name ?? 'this project';
  const description = toProject
    ? targets.length
      ? 'The copy is written to .strukt/dashboards/ in that project’s repo, and its page there offers to add it to the config space. Its calls wait for you to confirm them there.'
      : 'Its sources read servers of more than one project, and a project’s dashboard reads only its own servers and the app’s. Copy it after its sources read one project.'
    : `The copy is saved on this Mac. Its sources keep reading ${fromName}’s servers, and its calls wait for you to confirm them in Home.`;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={toProject ? `Copy ${spec.title} to a project` : `Copy ${spec.title} to Home`}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={toProject && !to}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                await onCopy(toProject ? to : null);
              } catch (e) {
                setErr(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {toProject ? 'Copy to the project' : 'Copy to Home'}
          </Button>
        </>
      }
    >
      {toProject && targets.length ? (
        <div className={styles.if}>
          <label htmlFor={id}>Project</label>
          <Select
            id={id}
            label="Copy to"
            value={to}
            onChange={setTo}
            options={targets.map((t) => ({ value: t, label: projects.find((p) => p.id === t)?.name ?? t }))}
          />
        </div>
      ) : null}
      {err ? (
        <span className={styles.ferr} role="alert">
          {err}
        </span>
      ) : null}
    </Dialog>
  );
}

/**
 * One call of a tool its server doesn't mark read-only, shown in full before you allow it.
 * Says plainly that Strukt can't tell whether it changes anything.
 */
function AllowDialog({
  open,
  sourceId,
  servers,
  load,
  onClose,
  onAllow,
}: {
  open: boolean;
  sourceId: string;
  servers: DashboardServer[] | null;
  load: (sourceId: string) => Promise<UnmarkedCall>;
  onClose: () => void;
  onAllow: (sourceId: string, hash: string, tool: string) => Promise<void>;
}) {
  // The call as read for this opening; a new opening reads it again.
  const [read, setRead] = useState<{ n: number; call?: UnmarkedCall; err?: string } | null>(null);
  const [opened, setOpened] = useState({ open, n: 0 });
  if (opened.open !== open) setOpened({ open, n: opened.n + 1 });
  const [busy, setBusy] = useState(false);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const n = opened.n;
  useEffect(() => {
    if (!open) return;
    let live = true;
    loadRef
      .current(sourceId)
      .then((c) => live && setRead({ n, call: c }))
      .catch((e: unknown) => live && setRead({ n, err: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, [open, sourceId, n]);
  const fresh = read?.n === n ? read : null;
  const call = fresh?.call ?? null;
  const err = actionErr ?? fresh?.err ?? null;
  const setErr = setActionErr;
  const name = call
    ? serverLabel(
        servers,
        call.project ? { server: call.serverId, project: call.project } : { server: call.serverId },
      )
    : '';
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      width={560}
      title={call ? `Allow ${call.tool}?` : 'Allow this call?'}
      description={
        call
          ? `${call.server} doesn’t mark ${call.tool} as read-only, so Strukt can’t tell whether calling it changes anything. Allow it only if you know this call just reads. If the call or the tool changes, Strukt asks again.`
          : 'Reading the call…'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Not now
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!call}
            onClick={async () => {
              if (!call) return;
              setBusy(true);
              setErr(null);
              try {
                await onAllow(call.sourceId, call.hash, call.tool);
              } catch (e) {
                setErr(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Allow this call
          </Button>
        </>
      }
    >
      {call ? (
        <ul className={styles.calls} aria-label="Call">
          <li>
            <div className={styles.callHead}>
              <b>{name}</b>
              <code>{call.tool}</code>
              <span className={styles.unsaved}>Not marked read-only</span>
            </div>
            {call.description ? <p className={styles.fhint}>{call.description}</p> : null}
            <pre className={styles.code}>{JSON.stringify(call.args, null, 2)}</pre>
          </li>
        </ul>
      ) : null}
      {err ? (
        <span className={styles.ferr} role="alert">
          {err}
        </span>
      ) : null}
    </Dialog>
  );
}

/** The exact calls a dashboard makes, shown before you let the daemon refresh it with them. */
function ApproveDialog({
  open,
  spec,
  waiting,
  servers,
  onClose,
  onApprove,
}: {
  open: boolean;
  spec: DashboardSpec;
  waiting: SourceStatus[];
  servers: DashboardServer[] | null;
  onClose: () => void;
  onApprove: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      width={560}
      title={`Confirm ${spec.title}’s calls`}
      description="Strukt refreshes this dashboard with exactly these read-only calls, without AI. Tools not marked read-only are left out. Confirm only servers you trust."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Not now
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                await onApprove();
              } catch (e) {
                setErr(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Confirm {waiting.length === 1 ? 'the call' : `${waiting.length} calls`}
          </Button>
        </>
      }
    >
      <ul className={styles.calls} aria-label="Calls">
        {waiting.map((w) => {
          const src = spec.sources[w.id];
          const name = serverLabel(servers, src ? refOf(src) : { server: w.server });
          return (
            <li key={w.id}>
              <div className={styles.callHead}>
                <b>{name}</b>
                <code>{w.tool ?? w.resource}</code>
                {w.state === 'changed' ? <span className={styles.unsaved}>Changed</span> : null}
              </div>
              <pre className={styles.code}>{JSON.stringify(src?.args ?? {}, null, 2)}</pre>
            </li>
          );
        })}
      </ul>
      {err ? (
        <span className={styles.ferr} role="alert">
          {err}
        </span>
      ) : null}
    </Dialog>
  );
}
