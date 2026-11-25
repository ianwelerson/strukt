import {
  GRID_COLUMNS,
  linkHost,
  safeLink,
  type DashboardRow,
  type DashboardWidget,
  type SourceProblem,
  type WidgetKind,
  type WidgetResult,
} from '@strukt/shared/browser';
import { clsx } from 'clsx';
import { CircleAlert, Clock, ExternalLink } from 'lucide-react';
import { useContext, useState, type CSSProperties, type ReactNode } from 'react';
import { BarChart, ChartViewToggle, hasPoints, LineChart, seriesFrom, SparklineWidget } from './Charts';
import { field, formatUpdated, num } from './format';
import { ListWidget, StatusWidget, TableWidget } from './Items';
import {
  ProgressWidget,
  SectionWidget,
  StatWidget,
  TextWidget,
  TimelineWidget,
  timelineEvents,
} from './Others';
import { DashboardFixContext, DashboardLinkContext, EmptyState, type OpenLink, type RunFix } from './parts';
import styles from './Dashboard.module.css';

/** What each kind says when it has nothing to draw and the spec gave no `empty` text. */
export const DEFAULT_EMPTY: Record<WidgetKind, string> = {
  stat: 'No value yet',
  line: 'Nothing in this range',
  bar: 'Nothing in this range',
  sparkline: 'Nothing in this range',
  table: 'No rows',
  list: 'Nothing here yet',
  status: 'Nothing to show',
  progress: 'No value yet',
  timeline: 'No events in this range',
  text: '',
  section: '',
};

export interface DashboardWidgetViewProps {
  widget: DashboardWidget;
  /** Rows the engine fetched for this widget. Leave out before the first refresh. */
  result?: WidgetResult;
  /** For ages and "Updated 2 min ago", epoch ms. Defaults to the time of render. */
  now?: number;
  /** Things the app puts in the header: source icons, a drag grip. */
  aside?: ReactNode;
  className?: string;
}

/** The given time, or the time of the first render. */
function useNow(now: number | undefined): number {
  const [mounted] = useState(Date.now);
  return now ?? mounted;
}

/** Draws one widget from its spec and its already-fetched rows; never fetches. */
export function DashboardWidgetView({
  widget,
  result,
  now: nowProp,
  aside,
  className,
}: DashboardWidgetViewProps) {
  const open = useContext(DashboardLinkContext);
  const runFix = useContext(DashboardFixContext);
  const now = useNow(nowProp);
  // A chart's table view; its toggle sits in the header, so the plot keeps the whole body.
  const [table, setTable] = useState(false);
  if (widget.type === 'section')
    return (
      <div className={className} data-widget={widget.id} data-kind="section">
        <SectionWidget props={widget.props} />
      </div>
    );

  const rows = result?.rows ?? [];
  const label = widget.props.label;
  const statLink = widget.type === 'stat' ? safeLink(widget.props.link) : null;
  const body =
    widget.type === 'text' ? <TextWidget props={widget.props} /> : renderBody(widget, rows, now, table);
  const chart = (widget.type === 'line' || widget.type === 'bar') && !!body;
  const empty = widget.type === 'text' ? null : (widget.props.empty ?? DEFAULT_EMPTY[widget.type]);
  const state =
    widget.type === 'text' ? 'ok' : !result ? 'waiting' : body ? 'ok' : result.error ? 'error' : 'empty';

  return (
    <section
      className={clsx(styles.widget, className)}
      data-widget={widget.id}
      data-kind={widget.type}
      data-state={state}
      data-stale={result?.stale ? '' : undefined}
      aria-label={label}
    >
      {label || statLink || aside || chart ? (
        <div className={styles.head}>
          {label ? <span className={styles.title}>{label}</span> : <span className={styles.title} />}
          {statLink ? (
            <a
              className={styles.open}
              href={statLink}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open ${linkHost(statLink)}`}
              aria-label={`Open ${label ?? 'link'} (${linkHost(statLink)})`}
              onClick={(e) => {
                if (!open) return;
                e.preventDefault();
                open(statLink);
              }}
            >
              <ExternalLink />
            </a>
          ) : null}
          {chart ? <ChartViewToggle table={table} onTable={() => setTable(!table)} /> : null}
          {aside ? <span className={styles.aside}>{aside}</span> : null}
        </div>
      ) : null}
      <div className={styles.body}>
        {state === 'waiting' ? (
          <EmptyState>Waiting for the first refresh</EmptyState>
        ) : state === 'empty' ? (
          <EmptyState>
            <b className={styles.emptyTitle}>{empty}</b>
            <span>
              {result?.updatedAt
                ? `The last refresh, ${formatUpdated(result.updatedAt, now).replace(/^Updated /, '')}, gave no rows to show.`
                : 'The source gave no rows to show.'}
            </span>
            <Fix fix={{ fix: 'refresh', fixLabel: 'Refresh' }} run={runFix} />
          </EmptyState>
        ) : state === 'error' ? (
          <EmptyState>
            <b className={styles.emptyTitle}>No data yet</b>
            <span>{result?.error}</span>
            {result?.problem ? <Fix fix={result.problem} run={runFix} /> : null}
          </EmptyState>
        ) : (
          body
        )}
      </div>
      {result?.error && body ? (
        <div className={styles.err} role="status">
          <CircleAlert aria-hidden="true" />
          <span>{result.error} Showing the last values.</span>
          {result.problem ? <Fix fix={result.problem} run={runFix} /> : null}
        </div>
      ) : null}
      {result && (result.stale || result.truncated) && !result.error ? (
        <div className={clsx(styles.foot, result.stale && styles.stale)}>
          <Clock aria-hidden="true" />
          <span>
            {result.stale
              ? `Not current. ${formatUpdated(result.updatedAt, now)}`
              : formatUpdated(result.updatedAt, now)}
            {result.truncated ? '. Shows the latest 1,000 rows' : ''}
          </span>
        </div>
      ) : null}
    </section>
  );
}

/** A widget's one fix: a button when the app runs fixes, else its words. */
function Fix({
  fix,
  run,
}: {
  fix: Pick<SourceProblem, 'fixLabel'> & { fix: SourceProblem['fix'] };
  run: ((fix: SourceProblem['fix']) => void) | undefined;
}) {
  if (fix.fix === 'wait') return <span className={styles.fixText}>{fix.fixLabel}</span>;
  if (!run) return <span className={styles.fixText}>{fix.fixLabel}</span>;
  return (
    <button type="button" className={styles.fix} data-fix={fix.fix} onClick={() => run(fix.fix)}>
      {fix.fixLabel}
    </button>
  );
}

/** The widget's content, or `null` when its rows give it nothing to draw (the empty state). */
function renderBody(
  widget: Exclude<DashboardWidget, { type: 'text' | 'section' }>,
  rows: readonly DashboardRow[],
  now: number,
  table: boolean,
): ReactNode {
  if (rows.length === 0) return null;
  switch (widget.type) {
    case 'stat':
      return num(field(rows[0], widget.props.value)) === null ? null : (
        <StatWidget props={widget.props} rows={rows} />
      );
    case 'line': {
      const data = seriesFrom(widget.props, rows);
      return hasPoints(data) ? (
        <LineChart props={widget.props} data={data} columns={widget.w} table={table} />
      ) : null;
    }
    case 'bar': {
      const data = seriesFrom(widget.props, rows);
      return hasPoints(data) ? (
        <BarChart props={widget.props} data={data} columns={widget.w} table={table} />
      ) : null;
    }
    case 'sparkline':
      return rows.some((r) => num(field(r, widget.props.value)) !== null) ? (
        <SparklineWidget props={widget.props} rows={rows} />
      ) : null;
    case 'table':
      return <TableWidget props={widget.props} rows={rows} />;
    case 'list':
      return <ListWidget props={widget.props} rows={rows} now={now} />;
    case 'status':
      return <StatusWidget props={widget.props} rows={rows} />;
    case 'progress':
      return num(field(rows[0], widget.props.value)) === null ? null : (
        <ProgressWidget props={widget.props} rows={rows} />
      );
    case 'timeline': {
      const events = timelineEvents(widget.props, rows);
      return events.length ? <TimelineWidget props={widget.props} events={events} /> : null;
    }
  }
}

export interface DashboardGridProps {
  widgets: readonly DashboardWidget[];
  /** Fetched rows by widget id. */
  results?: Readonly<Record<string, WidgetResult | undefined>>;
  now?: number;
  /** Route links through the app's external-link handling (default browser). */
  onOpenLink?: OpenLink;
  /** Runs a widget's fix (Refresh, Open Connections…). Without it, fixes show as words. */
  onFix?: RunFix;
  /** Extra header content per widget (source icons, edit grip). */
  aside?: (widget: DashboardWidget) => ReactNode;
}

/** Medium widths: narrow widgets go to half width, wide ones to full. */
const mediumWidth = (w: number) => (w <= 5 ? 6 : w >= 7 ? GRID_COLUMNS : w);

/**
 * Each widget's height in rows once it is stretched down to the bottom of its band (widgets whose
 * rows overlap), as far as the cells under it are free. Rows size to their content, so a short
 * widget beside a tall one fills the band instead of leaving a gap under it.
 */
export function stretchedHeights(
  widgets: readonly Pick<DashboardWidget, 'id' | 'x' | 'y' | 'w' | 'h'>[],
): Record<string, number> {
  const out: Record<string, number> = {};
  const sorted = [...widgets].sort((a, b) => a.y - b.y);
  // Bands: runs of widgets whose row ranges touch.
  const bands: { top: number; bottom: number; items: typeof sorted }[] = [];
  for (const w of sorted) {
    const band = bands.at(-1);
    if (band && w.y < band.bottom) {
      band.bottom = Math.max(band.bottom, w.y + w.h);
      band.items.push(w);
    } else bands.push({ top: w.y, bottom: w.y + w.h, items: [w] });
  }
  for (const band of bands)
    for (const w of band.items) {
      let bottom = w.y + w.h;
      while (
        bottom < band.bottom &&
        !band.items.some(
          (o) => o !== w && o.x < w.x + w.w && w.x < o.x + o.w && o.y <= bottom && bottom < o.y + o.h,
        )
      )
        bottom++;
      out[w.id] = bottom - w.y;
    }
  return out;
}

/** Lays widgets on the 12-column grid at their x, y, w, h; narrow windows stack them. */
export function DashboardGrid({
  widgets,
  results = {},
  now: nowProp,
  onOpenLink,
  onFix,
  aside,
}: DashboardGridProps) {
  const now = useNow(nowProp);
  const heights = stretchedHeights(widgets);
  return (
    <DashboardFixContext.Provider value={onFix}>
      <DashboardLinkContext.Provider value={onOpenLink}>
        <div className={styles.gridWrap}>
          <div className={styles.grid}>
            {widgets.map((w) => (
              <div
                key={w.id}
                className={styles.cell}
                data-kind={w.type}
                style={
                  {
                    '--x': w.x + 1,
                    '--y': w.y + 1,
                    '--w': w.w,
                    '--h': heights[w.id] ?? w.h,
                    '--hc': w.h,
                    '--w-md': mediumWidth(w.w),
                  } as CSSProperties
                }
              >
                <DashboardWidgetView widget={w} result={results[w.id]} now={now} aside={aside?.(w)} />
              </div>
            ))}
          </div>
        </div>
      </DashboardLinkContext.Provider>
    </DashboardFixContext.Provider>
  );
}
