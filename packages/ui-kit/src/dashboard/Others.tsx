import {
  safeLink,
  type DashboardRow,
  type ProgressProps,
  type SectionProps,
  type StatProps,
  type TextProps,
  type TimelineProps,
} from '@strukt/shared/browser';
import { clsx } from 'clsx';
import { Fragment, type ReactNode } from 'react';
import { field, formatTime, formatValue, num, toTime } from './format';
import { ItemLink, Legend, seriesClass } from './parts';
import { Sparkline } from './Charts';
import styles from './Dashboard.module.css';

// ---------- stat ----------

/** The change against the previous window, colored only when the spec says which way is good. */
function delta(value: number, previous: number | null, good: StatProps['good']) {
  if (previous === null) return null;
  const diff = value - previous;
  if (diff === 0) return { text: 'Same as the window before', tone: undefined };
  const pct = previous !== 0 ? Math.abs(diff / previous) * 100 : null;
  const size =
    pct !== null ? `${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%` : formatValue(Math.abs(diff));
  const up = diff > 0;
  const tone = good ? ((up && good === 'high') || (!up && good === 'low') ? 'good' : 'bad') : undefined;
  return { text: `${up ? '+' : '−'}${size} vs the window before`, tone };
}

export function StatWidget({ props, rows }: { props: StatProps; rows: readonly DashboardRow[] }) {
  const row = rows[0];
  const value = num(field(row, props.value));
  const d =
    value !== null && props.previous ? delta(value, num(field(row, props.previous)), props.good) : null;
  const note = props.note ? field(row, props.note) : undefined;
  const spark = props.spark ? field(row, props.spark) : undefined;
  const text = formatValue(value, props.format, props.currency);
  return (
    <div className={styles.stat}>
      <div className={styles.value}>
        {text}
        {props.unit ? <small>{props.unit}</small> : null}
      </div>
      {d ? (
        <div className={styles.delta} data-tone={d.tone}>
          {d.text}
        </div>
      ) : null}
      {note !== undefined && note !== null && note !== '' ? (
        <div className={styles.delta}>{formatValue(note, 'text')}</div>
      ) : null}
      {Array.isArray(spark) ? <Sparkline values={spark.map(num)} label={`${props.label}, trend`} /> : null}
    </div>
  );
}

// ---------- progress ----------

export function ProgressWidget({ props, rows }: { props: ProgressProps; rows: readonly DashboardRow[] }) {
  const row = rows[0];
  const value = num(field(row, props.value)) ?? 0;
  const max = props.max ?? num(field(row, props.maxField)) ?? 0;
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const tone = pct >= 100 ? 'bad' : pct >= props.warn ? 'warn' : undefined;
  const note = props.note ? field(row, props.note) : undefined;
  const f = (v: number) => formatValue(v, props.format, props.currency);
  return (
    <div className={styles.prog}>
      <div className={styles.value}>
        {f(value)}{' '}
        <small>
          of {f(max)}
          {props.unit ? ` ${props.unit}` : ''}
        </small>
      </div>
      <div
        className={styles.meter}
        data-tone={tone}
        role="meter"
        aria-label={props.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
      >
        <b style={{ width: `${pct}%` }} />
        <u style={{ left: `${props.warn}%` }} aria-hidden="true" />
      </div>
      <div className={styles.note}>
        {note !== undefined && note !== null && note !== ''
          ? formatValue(note, 'text')
          : `${Math.round(pct)}% used, warns at ${props.warn}%`}
      </div>
    </div>
  );
}

// ---------- timeline ----------

export interface TimelineEvent {
  start: number;
  end: number | null;
  title: string;
  kind: number;
  href: unknown;
}

export function timelineEvents(props: TimelineProps, rows: readonly DashboardRow[]): TimelineEvent[] {
  const kinds = props.kinds.map((k) => k.value);
  const out: TimelineEvent[] = [];
  for (const row of rows) {
    const start = toTime(field(row, props.time));
    const kind = kinds.indexOf(String(field(row, props.kind)));
    if (start === null || kind < 0) continue;
    const end = props.end ? toTime(field(row, props.end)) : null;
    out.push({
      start,
      end: end !== null && end > start ? end : null,
      title: formatValue(field(row, props.title), 'text'),
      kind,
      href: field(row, props.link),
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

export function TimelineWidget({ props, events }: { props: TimelineProps; events: TimelineEvent[] }) {
  const lo = Math.min(...events.map((e) => e.start));
  const hi = Math.max(...events.map((e) => e.end ?? e.start));
  const span = hi - lo || 3_600_000;
  const from = lo - span * 0.03;
  const width = span * 1.06;
  const at = (t: number) => ((t - from) / width) * 100;
  // Five ticks, minus any that would read the same as the one before (two on one day, say).
  const ticks = Array.from({ length: 5 }, (_, i) => from + (width * (i + 0.5)) / 5).filter(
    (t, i, all) => i === 0 || formatTime(t, span) !== formatTime(all[i - 1]!, span),
  );
  return (
    <div className={styles.tl}>
      <Legend items={props.kinds.map((k) => k.label)} />
      <div className={styles.tlAxis} aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} style={{ left: `${at(t)}%`, transform: 'translateX(-50%)' }}>
            {formatTime(t, span)}
          </span>
        ))}
      </div>
      <div className={styles.track} role="list" aria-label={props.label}>
        {events.map((e, i) => {
          const kind = props.kinds[e.kind]!.label;
          const when = formatTime(e.start, span);
          const label = `${kind}: ${e.title}, ${when}`;
          const style = {
            left: `${at(e.start)}%`,
            ...(e.end !== null ? { width: `${at(e.end) - at(e.start)}%` } : {}),
          };
          return (
            <div role="listitem" key={i}>
              <ItemLink
                href={e.href}
                tip="Open this event"
                label={label}
                className={clsx(styles.mark, seriesClass(e.kind))}
                style={style}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- text ----------

/** Inline markdown: `code`, **bold**, *italic* and [links](https://…). Unsafe links show as text. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<code key={k++}>{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<b key={k++}>{m[2]}</b>);
    else if (m[3] !== undefined) out.push(<i key={k++}>{m[3]}</i>);
    else if (m[4] !== undefined) {
      const url = safeLink(m[5]);
      out.push(
        url ? (
          <ItemLink key={k++} href={url} tip="Open in your browser">
            {m[4]}
          </ItemLink>
        ) : (
          <Fragment key={k++}>{m[4]}</Fragment>
        ),
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A small markdown subset drawn as React elements; HTML in the text stays text. */
export function Markdown({ source }: { source: string }) {
  const blocks = source.trim().split(/\n\s*\n/);
  return (
    <>
      {blocks.map((block, i) => {
        const lines = block.split('\n');
        if (lines.every((l) => /^\s*[-*]\s+/.test(l)))
          return (
            <ul key={i}>
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(/^\s*[-*]\s+/, ''))}</li>
              ))}
            </ul>
          );
        return <p key={i}>{inline(lines.join(' '))}</p>;
      })}
    </>
  );
}

export function TextWidget({ props }: { props: TextProps }) {
  return (
    <div className={styles.text}>
      <Markdown source={props.markdown} />
    </div>
  );
}

export function SectionWidget({ props }: { props: SectionProps }) {
  return (
    <div className={styles.section}>
      <h3>{props.title}</h3>
      {props.note ? <span>{props.note}</span> : null}
    </div>
  );
}
