import {
  MAX_SERIES,
  type BarProps,
  type DashboardRow,
  type LineProps,
  type SparklineProps,
  type ValueFormat,
} from '@strukt/shared/browser';
import { clsx } from 'clsx';
import { ChartColumn, Table2 } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { field, formatValue, num, toTime, xLabel, yTicks } from './format';
import { Legend, seriesClass } from './parts';
import styles from './Dashboard.module.css';

export interface Series {
  label: string;
  values: (number | null)[];
}
export interface SeriesData {
  xs: unknown[];
  labels: string[];
  series: Series[];
  /** The time span of the x values, for picking date or hour labels (0 for categories). */
  span: number;
}

/** Turns rows into x values and up to four series, from named series or a group field. */
export function seriesFrom(
  props: Pick<LineProps, 'x' | 'series' | 'group'>,
  rows: readonly DashboardRow[],
): SeriesData {
  let xs: unknown[];
  let series: Series[];
  if (props.group) {
    const { by, y } = props.group;
    const keys: unknown[] = [];
    const seen = new Set<string>();
    const groups: string[] = [];
    for (const row of rows) {
      const x = field(row, props.x);
      const xk = String(x);
      if (!seen.has(xk)) {
        seen.add(xk);
        keys.push(x);
      }
      const g = String(field(row, by) ?? '—');
      if (!groups.includes(g) && groups.length < MAX_SERIES) groups.push(g);
    }
    const index = new Map(keys.map((k, i) => [String(k), i]));
    const names = props.group.labels ?? {};
    series = groups.map((g) => ({
      label: Object.hasOwn(names, g) ? names[g]! : g,
      values: keys.map(() => null as number | null),
    }));
    for (const row of rows) {
      const s = series[groups.indexOf(String(field(row, by) ?? '—'))];
      const i = index.get(String(field(row, props.x)));
      const v = num(field(row, y));
      if (s && i !== undefined && v !== null) s.values[i] = (s.values[i] ?? 0) + v;
    }
    xs = keys;
  } else {
    xs = rows.map((r) => field(r, props.x));
    series = (props.series ?? []).map((s) => ({
      label: s.label,
      values: rows.map((r) => num(field(r, s.field))),
    }));
  }
  const times = xs.map(toTime).filter((t): t is number => t !== null);
  const span = times.length > 1 ? Math.max(...times) - Math.min(...times) : 0;
  return { xs, labels: xs.map((x) => xLabel(x, span)), series, span };
}

export const hasPoints = (data: SeriesData) => data.series.some((s) => s.values.some((v) => v !== null));

const fmt = (v: number | null, f: ValueFormat, currency?: string) => formatValue(v, f, currency);

const readout = (data: SeriesData, i: number, f: ValueFormat, currency?: string) =>
  `${data.labels[i]}: ${data.series.map((s) => `${s.label} ${fmt(s.values[i] ?? null, f, currency)}`).join(', ')}`;

/**
 * How many x labels fit: about one per 85 px, from the widget's width in grid columns. The first
 * label sits flush left, so it reaches further right than a centered one and needs the room.
 */
const labelEvery = (n: number, columns: number) =>
  Math.max(1, Math.ceil(n / Math.max(3, Math.round(columns * 0.9))));

/** The table view every chart has: one row per x value, one column per series. */
export function ChartTable({
  data,
  format,
  currency,
  label,
}: {
  data: SeriesData;
  format: ValueFormat;
  currency?: string;
  label: string;
}) {
  return (
    <div className={styles.table} role="table" aria-label={label}>
      <div className={styles.tw}>
        <div
          className={clsx(styles.tr, styles.th)}
          role="row"
          style={{ '--cols': data.series.length } as CSSProperties}
        >
          <span role="columnheader" />
          {data.series.map((s, i) => (
            <span role="columnheader" key={i} className={styles.num}>
              {s.label}
            </span>
          ))}
          <span />
        </div>
        {data.labels.map((x, i) => (
          <div
            className={styles.tr}
            role="row"
            key={i}
            style={{ '--cols': data.series.length } as CSSProperties}
          >
            <span role="cell">{x}</span>
            {data.series.map((s, k) => (
              <span role="cell" key={k} className={styles.num}>
                {fmt(s.values[i] ?? null, format, currency)}
              </span>
            ))}
            <span />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Switches a chart between its plot and its table. */
export function ChartViewToggle({ table, onTable }: { table: boolean; onTable: () => void }) {
  return (
    <button
      type="button"
      className={styles.viewToggle}
      onClick={onTable}
      aria-pressed={table}
      aria-label={table ? 'Show as chart' : 'Show as table'}
      title={table ? 'Show as chart' : 'Show as table'}
    >
      {table ? <ChartColumn /> : <Table2 />}
    </button>
  );
}

/**
 * What sits above the plot: the legend when there are several series, and the table toggle when
 * the widget's header doesn't hold it. Nothing at all for one series in a widget.
 */
function ChartTop({
  data,
  table,
  onTable,
}: {
  data: SeriesData;
  table: boolean;
  /** Set when the chart keeps its own toggle; the widget passes none and shows it in its header. */
  onTable?: () => void;
}) {
  const legend = data.series.length > 1;
  if (!legend && !onTable) return null;
  return (
    <div className={styles.chartTop}>
      {legend ? <Legend items={data.series.map((s) => s.label)} /> : null}
      {onTable ? <ChartViewToggle table={table} onTable={onTable} /> : null}
    </div>
  );
}

/** The hovered point's values, floating over the plot next to the crosshair. */
function Tip({
  data,
  i,
  at,
  format,
  currency,
}: {
  data: SeriesData;
  i: number;
  /** Where the point is, 0 to 100 % of the plot's width. */
  at: number;
  format: ValueFormat;
  currency?: string;
}) {
  const several = data.series.length > 1;
  return (
    <div
      className={styles.tip}
      data-side={at > 60 ? 'left' : 'right'}
      style={{ '--at': `${at}%` } as CSSProperties}
      aria-live="polite"
    >
      <span className={styles.sr}>{readout(data, i, format, currency)}</span>
      <b aria-hidden="true">{data.labels[i]}</b>
      {data.series.map((s, k) => (
        <span key={k} className={clsx(styles.tipRow, seriesClass(k))} aria-hidden="true">
          {several ? <i className={styles.swatch} /> : null}
          <span>{s.label}</span>
          <em>{fmt(s.values[i] ?? null, format, currency)}</em>
        </span>
      ))}
    </div>
  );
}

function YAxis({
  ticks,
  top,
  format,
  currency,
}: {
  ticks: number[];
  top: number;
  format: ValueFormat;
  currency?: string;
}) {
  const labels = ticks.map((t) => fmt(t, format, currency));
  // Wide enough for the longest label, so big numbers never run into the plot.
  const width = Math.max(18, Math.max(...labels.map((l) => l.length)) * 7 + 2);
  return (
    <div className={styles.yax} style={{ width }} aria-hidden="true">
      {ticks.map((t, i) => (
        <span key={t} style={{ bottom: `${(t / top) * 100}%` }}>
          {labels[i]}
        </span>
      ))}
    </div>
  );
}

/**
 * The x labels. Points (a line) sit at their exact x, the first and last kept inside the plot;
 * bands (bars) sit at the middle of their column.
 */
function XAxis({ labels, columns, points }: { labels: string[]; columns: number; points: boolean }) {
  const n = labels.length;
  const every = labelEvery(n, columns);
  // Always label the last point; drop the one before it when they would touch.
  const shown = (i: number) => i === n - 1 || (i % every === 0 && n - 1 - i >= every);
  if (points)
    return (
      <div className={clsx(styles.xax, styles.xpoints)} aria-hidden="true">
        {labels.map((l, i) =>
          shown(i) ? (
            <span
              key={i}
              data-edge={n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : undefined}
              style={{ left: `${n > 1 ? (i / (n - 1)) * 100 : 50}%` }}
            >
              {l}
            </span>
          ) : null,
        )}
      </div>
    );
  return (
    <div className={styles.xax} style={{ '--n': n } as CSSProperties} aria-hidden="true">
      {labels.map((l, i) => (
        <span key={i}>{shown(i) ? l : ''}</span>
      ))}
    </div>
  );
}

export interface ChartViewProps<P> {
  props: P;
  data: SeriesData;
  /** The widget's width in grid columns, for label density. */
  columns: number;
  /**
   * Shows the table instead of the plot, when the widget's header holds the toggle. Leave out
   * and the chart keeps its own toggle above the plot.
   */
  table?: boolean;
}

/** The table state: the widget's when it passes one, else the chart's own. */
function useTable(controlled: boolean | undefined) {
  const [own, setOwn] = useState(false);
  return controlled === undefined
    ? { table: own, onTable: () => setOwn(!own) }
    : { table: controlled, onTable: undefined };
}

export function LineChart({ props, data, columns, table: tableProp }: ChartViewProps<LineProps>) {
  const [hover, setHover] = useState<number | null>(null);
  const { table, onTable } = useTable(tableProp);
  const n = data.xs.length;
  const max = Math.max(0, ...data.series.flatMap((s) => s.values.filter((v): v is number => v !== null)));
  const { ticks, top } = yTicks(max, props.yFormat);
  const px = (i: number) => (n > 1 ? (i / (n - 1)) * 1000 : 500);
  const py = (v: number) => 200 - (v / top) * 200;
  const path = (values: (number | null)[]) => {
    let d = '';
    let pen = false;
    values.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${px(i).toFixed(1)},${py(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const single = data.series.length === 1;
  return (
    <>
      <ChartTop data={data} table={table} onTable={onTable} />
      {table ? (
        <ChartTable data={data} format={props.yFormat} currency={props.currency} label={props.label} />
      ) : (
        <div className={styles.plot}>
          <YAxis ticks={ticks} top={top} format={props.yFormat} currency={props.currency} />
          <div className={styles.area} onMouseLeave={() => setHover(null)}>
            {ticks.map((t) => (
              <u key={t} style={{ bottom: `${(t / top) * 100}%` }} />
            ))}
            <svg viewBox="0 0 1000 200" preserveAspectRatio="none" role="img" aria-label={props.label}>
              {data.series.map((s, k) => (
                <g key={k} className={seriesClass(k)}>
                  {props.area && single ? (
                    <path className={styles.fill} d={`${path(s.values)}L${px(n - 1)},200L${px(0)},200Z`} />
                  ) : null}
                  <path
                    d={path(s.values)}
                    fill="none"
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              ))}
            </svg>
            {hover !== null ? <span className={styles.cross} style={{ left: `${px(hover) / 10}%` }} /> : null}
            {data.series.map((s, k) =>
              s.values.map((v, i) =>
                v !== null && (props.markers || hover === i || n === 1) ? (
                  <span
                    key={`${k}-${i}`}
                    className={clsx(styles.dot, seriesClass(k))}
                    style={{ left: `${px(i) / 10}%`, top: `${(py(v) / 200) * 100}%` }}
                  />
                ) : null,
              ),
            )}
            <div className={styles.hov}>
              {data.xs.map((_, i) => (
                <i
                  key={i}
                  // Each point's hover band is centered on it.
                  style={{
                    left: `${n > 1 ? ((i - 0.5) / (n - 1)) * 100 : 0}%`,
                    width: `${n > 1 ? 100 / (n - 1) : 100}%`,
                  }}
                  data-on={hover === i ? '' : undefined}
                  title={readout(data, i, props.yFormat, props.currency)}
                  onMouseEnter={() => setHover(i)}
                />
              ))}
            </div>
            {hover !== null ? (
              <Tip
                data={data}
                i={hover}
                at={px(hover) / 10}
                format={props.yFormat}
                currency={props.currency}
              />
            ) : null}
          </div>
          <XAxis labels={data.labels} columns={columns} points />
        </div>
      )}
    </>
  );
}

export function BarChart({ props, data, columns, table: tableProp }: ChartViewProps<BarProps>) {
  const [hover, setHover] = useState<number | null>(null);
  const { table, onTable } = useTable(tableProp);
  const n = data.xs.length;
  const at = (s: Series, i: number) => Math.max(0, s.values[i] ?? 0);
  const totals = data.xs.map((_, i) =>
    props.stacked
      ? data.series.reduce((t, s) => t + at(s, i), 0)
      : Math.max(0, ...data.series.map((s) => at(s, i))),
  );
  const { ticks, top } = yTicks(Math.max(0, ...totals), props.yFormat);
  const f = props.yFormat;
  const top2 = <ChartTop data={data} table={table} onTable={onTable} />;
  if (table)
    return (
      <>
        {top2}
        <ChartTable data={data} format={f} currency={props.currency} label={props.label} />
      </>
    );
  if (props.horizontal) {
    const hmax = Math.max(1, ...data.xs.map((_, i) => data.series.reduce((t, s) => t + at(s, i), 0)));
    return (
      <>
        {top2}
        <div
          className={styles.hbars}
          role="list"
          aria-label={props.label}
          onMouseLeave={() => setHover(null)}
        >
          {data.labels.map((label, i) => (
            <div
              key={i}
              className={styles.hrow}
              role="listitem"
              title={readout(data, i, f, props.currency)}
              onMouseEnter={() => setHover(i)}
            >
              <span>{label}</span>
              <span className={styles.htrack}>
                {data.series.map((s, k) =>
                  at(s, i) > 0 ? (
                    <span
                      key={k}
                      className={clsx(styles.hbar, seriesClass(k))}
                      style={{ width: `${(at(s, i) / hmax) * 100}%` }}
                    >
                      <b />
                    </span>
                  ) : null,
                )}
              </span>
              <span>
                {fmt(
                  data.series.reduce((t, s) => t + at(s, i), 0),
                  f,
                  props.currency,
                )}
              </span>
            </div>
          ))}
        </div>
      </>
    );
  }
  return (
    <>
      {top2}
      <div className={styles.plot}>
        <YAxis ticks={ticks} top={top} format={f} currency={props.currency} />
        <div className={styles.area} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <u key={t} style={{ bottom: `${(t / top) * 100}%` }} />
          ))}
          <div
            className={clsx(styles.bars, !props.stacked && styles.side)}
            style={{ '--n': n } as CSSProperties}
            role="img"
            aria-label={props.label}
          >
            {data.xs.map((_, i) => (
              <div
                key={i}
                className={styles.bc}
                data-on={hover === i ? '' : undefined}
                title={readout(data, i, f, props.currency)}
                onMouseEnter={() => setHover(i)}
              >
                {props.stacked ? (
                  <div className={styles.bs}>
                    {[...data.series.keys()]
                      .reverse()
                      .map((k) =>
                        at(data.series[k]!, i) > 0 ? (
                          <i
                            key={k}
                            className={seriesClass(k)}
                            style={{ height: `${(at(data.series[k]!, i) / top) * 100}%` }}
                          />
                        ) : null,
                      )}
                  </div>
                ) : (
                  data.series.map((s, k) => (
                    <div key={k} className={styles.bs}>
                      {at(s, i) > 0 ? (
                        <i className={seriesClass(k)} style={{ height: `${(at(s, i) / top) * 100}%` }} />
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            ))}
          </div>
          {hover !== null ? (
            <Tip data={data} i={hover} at={((hover + 0.5) / n) * 100} format={f} currency={props.currency} />
          ) : null}
        </div>
        <XAxis labels={data.labels} columns={columns} points={false} />
      </div>
    </>
  );
}

/** A trend line without axes; also drawn inside a stat. */
export function Sparkline({ values, label }: { values: readonly (number | null)[]; label: string }) {
  const pts = values
    .map((v, i) => [i, v] as const)
    .filter((p): p is readonly [number, number] => p[1] !== null);
  if (pts.length === 0) return null;
  const vs = pts.map((p) => p[1]);
  const mx = Math.max(...vs);
  const mn = Math.min(...vs);
  const n = Math.max(1, values.length - 1);
  const points = pts
    .map(([i, v]) => `${((i / n) * 100).toFixed(2)},${(26 - ((v - mn) / (mx - mn || 1)) * 24).toFixed(2)}`)
    .join(' ');
  return (
    <svg
      className={styles.spark}
      viewBox="0 0 100 28"
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <polyline
        points={points}
        fill="none"
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SparklineWidget({ props, rows }: { props: SparklineProps; rows: readonly DashboardRow[] }) {
  const values = rows.map((r) => num(field(r, props.value)));
  const last = [...values].reverse().find((v) => v !== null) ?? null;
  return (
    <div className={styles.stat}>
      <div className={styles.delta}>Latest {formatValue(last, props.format, props.currency)}</div>
      <Sparkline
        values={values}
        label={`${props.label}, latest ${formatValue(last, props.format, props.currency)}`}
      />
    </div>
  );
}
