/**
 * A published dashboard: the app's dashboard header (title, when it updated, Refresh, Install as
 * app), the range and filter bar, and the UI kit's widget grid over live rows. Everything shown
 * comes from the embedded spec and the viewer's own connectors; nothing fetched is ever markup
 * (the kit's widgets set text, never HTML), and only https links open.
 */
import {
  effectiveVars,
  formatUpdated,
  type DashboardControl,
  type SourceFix,
  type WidgetResult,
} from './kit';
import {
  Button,
  DashboardGrid,
  dashboardStyles as styles,
  Label,
  Segmented,
  Select,
  TooltipProvider,
} from './kit';
import { CircleAlert, Download, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { resultsOf } from '@strukt/skills-shared/page-engine';
import type { Live, LiveSnapshot, PageData } from './live';
import { sharedFailure } from './problems';

/** `24h` reads "24 hours", `1w` "1 week". */
export function spanText(span: string): string {
  const m = /^(\d+)([mhdw])$/.exec(span);
  if (!m) return span;
  const n = Number(m[1]);
  const [one, many] = (
    { m: ['min', 'min'], h: ['hour', 'hours'], d: ['day', 'days'], w: ['week', 'weeks'] } as const
  )[m[2] as 'm'];
  return `${n} ${n === 1 ? one : many}`;
}

/** `5m` reads "every 5 min", `1h` "every hour". */
export function everyText(refresh: string): string {
  const m = /^(\d+)([mh])$/.exec(refresh);
  if (!m) return '';
  const n = Number(m[1]);
  if (m[2] === 'h') return n === 1 ? 'every hour' : `every ${n} hours`;
  return n === 1 ? 'every minute' : `every ${n} min`;
}

/**
 * A widget whose sources haven't answered yet, and haven't failed, has no result: the kit then
 * says it waits for the first refresh, not that the source gave no rows.
 */
export function answeredOnly(results: Record<string, WidgetResult>): Record<string, WidgetResult> {
  return Object.fromEntries(Object.entries(results).filter(([, r]) => r.updatedAt !== undefined || r.error));
}

/** Rows whose link isn't https lose it: a published page opens only https links. */
export function httpsOnly(results: Record<string, WidgetResult>): Record<string, WidgetResult> {
  const out: Record<string, WidgetResult> = {};
  for (const [id, r] of Object.entries(results))
    out[id] = {
      ...r,
      rows: r.rows.map((row) => {
        const link = row._link;
        if (link === undefined || (typeof link === 'string' && link.startsWith('https://'))) return row;
        const { _link: _drop, ...rest } = row;
        return rest;
      }),
    };
  return out;
}

export const openHttps = (url: string) => {
  if (url.startsWith('https://')) window.open(url, '_blank', 'noopener,noreferrer');
};

export interface AppProps {
  data: PageData;
  /** Null while the page waits for Claude, or outside it. */
  live: Live | null;
  /** Hears each new snapshot of the live sources; returns the unsubscribe. */
  subscribe: (fn: (snapshot: LiveSnapshot) => void) => () => void;
  /** Why there is no live data at all (outside Claude, no connectors here). */
  offline: string | null;
  vars: Record<string, string | number | boolean>;
  chosen: Record<string, string>;
  onChoose: (vars: Record<string, string>) => void;
  /** Install as app, when the desktop app can install this page. */
  install: (() => void) | null;
  onPermissions: (() => void) | null;
  now?: () => number;
}

function ControlBar({
  controls,
  vars,
  onChoose,
}: {
  controls: readonly DashboardControl[];
  vars: Record<string, string | number | boolean>;
  onChoose: (v: Record<string, string>) => void;
}) {
  if (!controls.length) return null;
  return (
    <div className={`${styles.bar} ${styles.barScroll}`} role="group" aria-label="Range and filters">
      {controls.map((c) => (
        <div key={c.var} className={styles.ctl}>
          <Label>{c.label}</Label>
          {c.kind === 'range' ? (
            <Segmented
              label={c.label}
              value={String(vars[c.var] ?? c.options[0])}
              onChange={(v) => onChoose({ [c.var]: v })}
              options={c.options.map((o) => ({ value: o, label: spanText(o) }))}
            />
          ) : (
            <Select
              label={c.label}
              value={String(vars[c.var] ?? '')}
              onChange={(v) => onChoose({ [c.var]: v })}
              options={[{ value: '', label: 'All' }, ...c.options]}
            />
          )}
        </div>
      ))}
    </div>
  );
}

export function App({
  data,
  live,
  subscribe,
  offline,
  vars,
  chosen,
  onChoose,
  install,
  onPermissions,
  now = Date.now,
}: AppProps) {
  const { spec } = data;
  const [snap, setSnap] = useState<LiveSnapshot | null>(() => live?.snapshot() ?? null);
  const [tick, setTick] = useState(now);
  // "Updated 4m ago" moves on its own.
  useEffect(() => {
    const t = setInterval(() => setTick(now()), 30_000);
    return () => clearInterval(t);
  }, [now]);
  useEffect(
    () =>
      subscribe((s) => {
        setSnap(s);
        setTick(now());
      }),
    [subscribe, now],
  );

  const results = useMemo(
    () => (snap ? httpsOnly(answeredOnly(resultsOf(spec, snap.sources, vars, tick))) : {}),
    [snap, spec, vars, tick],
  );
  const ages = snap
    ? Object.values(snap.sources).flatMap((s) => (s.rows && s.at !== null ? [s.at] : []))
    : [];
  const updatedAt = ages.length ? Math.min(...ages) : null;
  const shared = snap ? sharedFailure(Object.values(snap.sources).map((s) => s.problem)) : null;
  const banner = offline ?? shared?.reason ?? null;
  const shownResults = shared
    ? Object.fromEntries(
        Object.entries(results).map(([id, r]) => [id, { ...r, error: undefined, problem: undefined }]),
      )
    : results;

  const runFix = (fix: SourceFix) => {
    if (!live) return;
    if (fix === 'refresh') void live.refreshNow();
    else if (fix === 'review-call') void live.allow();
    else if (fix === 'review-calls') onPermissions?.();
  };

  const fresh = offline
    ? 'Not connected'
    : snap?.refreshing
      ? 'Refreshing'
      : updatedAt === null
        ? 'Waiting for the first refresh'
        : formatUpdated(updatedAt, tick);

  return (
    <TooltipProvider>
      <div className={`${styles.main} sk-page`}>
        <div className={styles.dh}>
          <h3 title={spec.description ?? spec.title}>{spec.title}</h3>
          <span className={styles.mut} data-fresh="">
            {fresh}
            {offline ? '' : `, ${everyText(spec.refresh)}`}
          </span>
          <div className={styles.r}>
            {install ? (
              <Button size="sm" variant="ghost" icon={<Download size={14} />} onClick={install}>
                <span className={styles.bl}>Install as app</span>
              </Button>
            ) : null}
            {live ? (
              <Button
                size="sm"
                variant="ghost"
                icon={<RefreshCw size={14} />}
                loading={snap?.refreshing ?? false}
                aria-label="Refresh now"
                onClick={() => void live.refreshNow()}
              >
                <span className={styles.bl}>Refresh</span>
              </Button>
            ) : null}
          </div>
        </div>
        <ControlBar
          controls={spec.controls ?? []}
          vars={vars}
          onChoose={(v) => onChoose({ ...chosen, ...v })}
        />
        {banner ? (
          <div className={styles.banner} role="alert">
            <CircleAlert size={14} aria-hidden />
            <span>{banner}</span>
            {shared && !offline && shared.fix !== 'wait' ? (
              <button type="button" className="sk-fix" onClick={() => runFix(shared.fix)}>
                {shared.fixLabel}
              </button>
            ) : null}
          </div>
        ) : null}
        <div className={styles.scroll}>
          {spec.description ? <p className="sk-desc">{spec.description}</p> : null}
          <DashboardGrid
            widgets={spec.widgets}
            results={shownResults}
            now={tick}
            onOpenLink={openHttps}
            onFix={runFix}
          />
          <p className="sk-stamp">
            Built from {data.build.specPath} by Strukt Dashboards {data.build.skill}. Reads your own
            connectors.
          </p>
        </div>
      </div>
    </TooltipProvider>
  );
}

export { effectiveVars };
