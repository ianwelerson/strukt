/**
 * Where a dashboard's rows come from: the refresh engine (D18.5) in the daemon. This hook is
 * the one place the dashboards UI talks to it: the latest rows from `dashboards.get` (read
 * again on a timer, since refreshes send no events), Refresh, confirming the calls, and Test
 * this source. In the plain-browser preview the sample dashboard gets the catalog's example
 * rows and nothing refreshes.
 */
import {
  effectiveVars,
  type DashboardControl,
  type DashboardRow,
  type DashboardSource,
  type DashboardSpec,
  type WidgetResult,
} from '@strukt/shared/browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../../home/useHome';
import { sampleResults } from './sample';

/** A project's dashboard, or one of the app's (Home, D18.9). */
export type DashboardScope = { projectId: string } | { app: true };

export type SourceState =
  | 'ok'
  | 'pending'
  | 'error'
  | 'needs_approval'
  | 'changed'
  | 'refused'
  /** The server it reads isn't added on this Mac. */
  | 'needs_server'
  /** Its tool isn't marked read-only: it refreshes only once you allow the exact call. */
  | 'unmarked';

/** A source's exact call of a tool its server doesn't mark read-only, for the allow card. */
export interface UnmarkedCall {
  sourceId: string;
  serverId: string;
  server: string;
  project: string | null;
  tool: string;
  description: string | null;
  args: Record<string, unknown>;
  annotations: Record<string, unknown>;
  hash: string;
  allowed: boolean;
}

/** A source as the engine reports it. */
export interface SourceStatus {
  id: string;
  server: string;
  tool: string | null;
  resource: string | null;
  state: SourceState;
  error: string | null;
  updatedAt: number | null;
  rows: number;
  truncated: boolean;
}

/** A control of the range and filter bar, with your value and the dashboard's default. */
export interface ControlView {
  control: DashboardControl;
  value: string;
  default: string;
}

interface DashboardView {
  controls: ControlView[];
  results: Record<string, WidgetResult>;
  sources: SourceStatus[];
  offline: boolean;
  updatedAt: number | null;
}

export interface SourceTest {
  rows: DashboardRow[];
  ms: number;
  truncated?: boolean;
  error?: string | null;
}

export interface ApproveOutcome {
  approved: string[];
  refused: { source: string; reason: string }[];
}

export interface DashboardResults {
  /** The header's range and filter bar, with your values. */
  controls: ControlView[];
  /** Rows by widget id; a widget missing here waits for its first refresh. */
  results: Readonly<Record<string, WidgetResult | undefined>>;
  /** Each source's state: whether it waits for you to confirm its call, failed, or is fine. */
  sources: SourceStatus[];
  offline: boolean;
  /** The oldest data the dashboard shows. */
  updatedAt: number | null;
  /** Refresh now; undefined when nothing here can refresh. */
  refresh?: () => Promise<void>;
  refreshing: boolean;
  /** Confirms the dashboard's calls as they are now; undefined when nothing here can. */
  approve?: () => Promise<ApproveOutcome>;
  /** The exact call of a source whose tool isn't marked read-only; undefined when nothing here can. */
  unmarkedCall?: (sourceId: string) => Promise<UnmarkedCall>;
  /** Allows that exact call (by the hash the card showed), so refresh may make it. */
  allowUnmarked?: (sourceId: string, hash: string) => Promise<void>;
  /** Runs one source once and shows its rows, saving nothing; undefined when nothing here can. */
  testSource?: (
    sourceId: string,
    source: DashboardSource,
    vars?: Record<string, unknown>,
  ) => Promise<SourceTest>;
  /** Reads the latest again (after a save). */
  reload: () => Promise<void>;
  /** Sets your value for controls of the bar (null: back to the default), then refreshes. */
  setView: (vars: Record<string, string | null>) => Promise<void>;
}

/**
 * A dashboard with no data yet whose calls are confirmed (one just built, or one the engine
 * hasn't reached yet) fetches once when it opens, instead of waiting for Refresh.
 */
export const needsFirstFetch = (view: Pick<DashboardView, 'sources' | 'offline'>): boolean =>
  !view.offline &&
  view.sources.length > 0 &&
  view.sources.every((s) => s.updatedAt === null) &&
  view.sources.some((s) => s.state === 'pending');

/** While a dashboard is open, its rows are read again this often. */
export const DASHBOARD_POLL_MS = 15_000;

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const projectOf = (scope: DashboardScope) => ('projectId' in scope ? scope.projectId : null);
const EMPTY: DashboardView = { controls: [], results: {}, sources: [], offline: false, updatedAt: null };

/** The plain-browser preview: the sample dashboard's example rows. */
function previewView(dashboardId: string | null, vars: Record<string, unknown> = {}): DashboardView {
  if (!dashboardId) return EMPTY;
  const results = sampleResults(dashboardId, vars);
  return { ...EMPTY, results, updatedAt: Object.values(results)[0]?.updatedAt ?? null };
}

/** The bar in the plain-browser preview: the spec's defaults and choices kept in memory. */
function previewControls(
  spec: DashboardSpec | null | undefined,
  chosen: Record<string, string>,
): ControlView[] {
  if (!spec?.controls) return [];
  const vars = effectiveVars(spec, chosen);
  return spec.controls.map((control) => ({
    control,
    value: String(vars[control.var] ?? ''),
    default: String(spec.vars[control.var] ?? ''),
  }));
}

export function useDashboardResults(
  scope: DashboardScope,
  dashboardId: string | null,
  /** The open spec, for the bar in the plain-browser preview. */
  spec?: DashboardSpec | null,
): DashboardResults {
  const b = bridge();
  const projectId = projectOf(scope);
  const key = `${projectId ?? ''}:${dashboardId ?? ''}`;
  // Rows belong to the dashboard they were read for; another one shows nothing until read.
  const [loaded, setLoaded] = useState<{ key: string; view: DashboardView }>({ key: '', view: EMPTY });
  const [refreshing, setRefreshing] = useState(false);

  /** Reads the dashboard's latest rows; sets nothing itself. */
  const read = useCallback(async (): Promise<{ key: string; view: DashboardView } | null> => {
    if (!dashboardId || !b) return null;
    try {
      const v = await b.query<DashboardView>('dashboards.get', { projectId, dashboardId });
      return {
        key,
        view: {
          controls: v.controls ?? [],
          results: v.results ?? {},
          sources: v.sources ?? [],
          offline: !!v.offline,
          updatedAt: v.updatedAt ?? null,
        },
      };
    } catch {
      // A dashboard the engine doesn't know yet (just saved): widgets wait.
      return { key, view: EMPTY };
    }
  }, [b, key, projectId, dashboardId]);
  const load = useCallback(async () => {
    const r = await read();
    if (r) setLoaded(r);
  }, [read]);

  // Each dashboard fetches on its own at most once per time it opens.
  const fetchedFirst = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    const run = () => {
      read()
        .then((r) => {
          if (!live || !r) return;
          setLoaded(r);
          if (!b || !dashboardId || fetchedFirst.current === key || !needsFirstFetch(r.view)) return;
          fetchedFirst.current = key;
          setRefreshing(true);
          b.write('dashboards.refresh', { projectId, dashboardId })
            .catch(() => {
              // Offline or a source that can't refresh: its widgets say why.
            })
            .then(() => read())
            .then((next) => live && next && setLoaded(next))
            .catch(() => {})
            .finally(() => live && setRefreshing(false));
        })
        .catch(() => {});
    };
    run();
    const t = b && dashboardId ? setInterval(run, DASHBOARD_POLL_MS) : null;
    return () => {
      live = false;
      if (t) clearInterval(t);
    };
  }, [read, b, dashboardId, key, projectId]);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const view = !b
    ? {
        ...previewView(dashboardId, spec ? effectiveVars(spec, chosen) : {}),
        controls: previewControls(spec, chosen),
      }
    : loaded.key === key
      ? loaded.view
      : EMPTY;

  const setView = async (vars: Record<string, string | null>) => {
    if (!b || !dashboardId) {
      setChosen((cur) => {
        const next = { ...cur };
        for (const [k, v] of Object.entries(vars))
          if (v === null) delete next[k];
          else next[k] = v;
        return next;
      });
      return;
    }
    try {
      await b.write('dashboards.setView', { projectId, dashboardId, vars });
      setRefreshing(true);
      try {
        await b.write('dashboards.refresh', { projectId, dashboardId });
      } catch {
        // Offline or a source that can't refresh: its widgets say why.
      } finally {
        setRefreshing(false);
      }
      await load();
    } catch (e) {
      throw new Error(errorText(e), { cause: e });
    }
  };

  const refresh =
    b && dashboardId
      ? async () => {
          setRefreshing(true);
          try {
            await b.write('dashboards.refresh', { projectId, dashboardId });
            await load();
          } finally {
            setRefreshing(false);
          }
        }
      : undefined;

  const approve =
    b && dashboardId
      ? async () => {
          try {
            const r = await b.write<ApproveOutcome>('dashboards.approve', { projectId, dashboardId });
            await load();
            return r;
          } catch (e) {
            throw new Error(errorText(e), { cause: e });
          }
        }
      : undefined;

  const unmarkedCall =
    b && dashboardId
      ? async (sourceId: string) => {
          try {
            return await b.query<UnmarkedCall>('dashboards.unmarkedCall', {
              projectId,
              dashboardId,
              sourceId,
            });
          } catch (e) {
            throw new Error(errorText(e), { cause: e });
          }
        }
      : undefined;

  const allowUnmarked =
    b && dashboardId
      ? async (sourceId: string, hash: string) => {
          try {
            await b.write('dashboards.allowUnmarked', { projectId, dashboardId, sourceId, hash });
            await load();
          } catch (e) {
            throw new Error(errorText(e), { cause: e });
          }
        }
      : undefined;

  const testSource = b
    ? async (_sourceId: string, source: DashboardSource, vars?: Record<string, unknown>) => {
        const started = Date.now();
        const r = await b.write<{ rows: DashboardRow[]; truncated: boolean; error: string | null }>(
          'dashboards.test',
          { projectId, source, ...(vars && Object.keys(vars).length ? { vars } : {}) },
        );
        return { ...r, ms: Date.now() - started };
      }
    : undefined;

  return {
    ...view,
    refresh,
    refreshing,
    approve,
    unmarkedCall,
    allowUnmarked,
    testSource,
    reload: load,
    setView,
  };
}
