import { useLayoutEffect, useRef, useState } from 'react';
import { percent, type ActivityEvent, type GovernorStatus } from '../data/governor';
import a from './Activity.module.css';

/** The engine's events the timeline marks, and the tone of each. */
export const MARKS: Record<string, string> = {
  'governor.froze': 'yellow',
  'governor.resumed': 'green',
  'governor.killed': 'red',
  'governor.started': 'green',
  'governor.interrupted': 'yellow',
  'governor.level_changed': 'yellow',
  'governor.terminals_heavy': 'yellow',
};
const SEVERITY = ['green', 'yellow', 'red'];

/** A level change takes its new level's tone: OK green, tight yellow, critical or worse red. */
const toneOf = (e: ActivityEvent) =>
  e.type === 'governor.level_changed'
    ? e.data.to === 'ok'
      ? 'green'
      : e.data.to === 'tight'
        ? 'yellow'
        : 'red'
    : (MARKS[e.type] ?? 'yellow');

/** The chart's frame, in CSS pixels (the SVG is drawn at its real size, so text never scales). */
export const CHART = {
  height: 150,
  left: 44,
  right: 24,
  /** The two marker rows, above the plot's 100% line. */
  lanes: [12, 30],
  bottom: 124,
  /** Markers closer than this merge into one, with a count. */
  merge: 16,
  /** A label narrower than this is left out; the marker's hover list still names it. */
  minLabel: 48,
} as const;

export interface MarkCluster {
  x: number;
  lane: number;
  tone: string;
  /** Oldest first. */
  events: ActivityEvent[];
  label: { text: string; x: number; anchor: 'start' | 'end' } | null;
}

/**
 * Places the event markers so none overlap: markers that fall within `CHART.merge` pixels of
 * each other become one marker with a count; neighbours alternate between two rows; each
 * label gets the room up to the next marker in its row (or the chart's edge), cut short with
 * an ellipsis, flipped to the marker's left when the right has no room, and left out when even
 * that is too narrow.
 */
export function layoutMarks(
  events: ActivityEvent[],
  x: (at: number) => number,
  width: number,
  text: (e: ActivityEvent) => string,
  measure: (s: string) => number,
): MarkCluster[] {
  const sorted = [...events].sort((p, q) => p.at - q.at || p.seq - q.seq);
  const groups: { x0: number; events: ActivityEvent[] }[] = [];
  for (const e of sorted) {
    const ex = x(e.at);
    const last = groups.at(-1);
    if (last && ex - last.x0 < CHART.merge) last.events.push(e);
    else groups.push({ x0: ex, events: [e] });
  }
  const clusters: MarkCluster[] = groups.map((g, k) => {
    const xs = g.events.map((e) => x(e.at));
    const tone = g.events
      .map(toneOf)
      .reduce((p, q) => (SEVERITY.indexOf(q) > SEVERITY.indexOf(p) ? q : p), 'green');
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, lane: k % 2, tone, events: g.events, label: null };
  });
  const right = width - CHART.right;
  clusters.forEach((c, k) => {
    const prev = clusters
      .slice(0, k)
      .reverse()
      .find((o) => o.lane === c.lane);
    const next = clusters.slice(k + 1).find((o) => o.lane === c.lane);
    const r = radius(c.events.length);
    const newest = c.events.at(-1)!;
    const full = c.events.length > 1 ? `${text(newest)} +${c.events.length - 1}` : text(newest);
    const roomRight = (next ? next.x - radius(next.events.length) - 8 : right) - (c.x + r + 4);
    const prevEnd = prev
      ? prev.label?.anchor === 'start'
        ? prev.x + radius(prev.events.length) + 4 + measure(prev.label.text)
        : prev.x + radius(prev.events.length)
      : CHART.left;
    const roomLeft = c.x - r - 4 - (prevEnd + 8);
    const fits = (room: number) => (room >= CHART.minLabel ? fit(full, room, measure) : null);
    const after = fits(roomRight);
    if (after && (measure(after) >= measure(full) || roomRight >= roomLeft)) {
      c.label = { text: after, x: c.x + r + 4, anchor: 'start' };
      return;
    }
    const before = fits(roomLeft);
    if (before) c.label = { text: before, x: c.x - r - 4, anchor: 'end' };
    else if (after) c.label = { text: after, x: c.x + r + 4, anchor: 'start' };
  });
  return clusters;
}

/** A single event's dot, or a wider badge that holds the count. */
const radius = (n: number) => (n > 1 ? badgeWidth(n) / 2 : 4);
/** The count a badge shows, and its width: round for one digit, a pill for more. */
const countText = (n: number) => (n > 99 ? '99+' : String(n));
const badgeWidth = (n: number) => Math.max(18, countText(n).length * 7 + 8);

/** `s`, cut with an ellipsis until it fits in `room` pixels. */
export function fit(s: string, room: number, measure: (s: string) => number): string | null {
  if (measure(s) <= room) return s;
  for (let n = s.length - 1; n > 3; n--) {
    const cut = `${s.slice(0, n).trimEnd()}…`;
    if (measure(cut) <= room) return cut;
  }
  return null;
}

/** Threshold labels on the left axis, pushed apart when two lines sit too close to read. */
export function axisLabels(ys: number[], gap = 12): number[] {
  const order = ys.map((y, i) => ({ y, i })).sort((p, q) => p.y - q.y);
  for (let k = 1; k < order.length; k++)
    if (order[k]!.y - order[k - 1]!.y < gap) order[k]!.y = order[k - 1]!.y + gap;
  const out: number[] = [];
  for (const o of order) out[o.i] = o.y;
  return out;
}

/** Text width at the chart's label size, measured in the UI font (estimated where no canvas). */
function useMeasure(): (s: string) => number {
  const ctx = useRef<CanvasRenderingContext2D | null | undefined>(undefined);
  return (s: string) => {
    if (ctx.current === undefined) {
      try {
        ctx.current = document.createElement('canvas').getContext('2d');
        if (ctx.current) {
          const font = getComputedStyle(document.documentElement).getPropertyValue('--font-ui');
          ctx.current.font = `11.5px ${font || 'system-ui, sans-serif'}`;
        }
      } catch {
        ctx.current = null;
      }
    }
    return ctx.current ? ctx.current.measureText(s).width : s.length * 6.4;
  };
}

/** Follows the element's width, so the chart is drawn at its real size. */
function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/** The most events a marker's hover list names; the rest are counted. */
const LIST_MAX = 8;

export function MemoryTimeline({
  status,
  points,
  events,
  span,
  text,
}: {
  status: GovernorStatus;
  points: { at: number; free: number }[];
  events: ActivityEvent[];
  span: { title: string; since: string; ms: number };
  text: (e: ActivityEvent) => string;
}) {
  const t = status.memory.thresholds;
  const [box, width] = useWidth<HTMLDivElement>(1076);
  const measure = useMeasure();
  const [open, setOpen] = useState<number | null>(null);
  // The engine's clock: the last reading, or the newest point.
  const now = Math.max(status.at, points.at(-1)?.at ?? 0);
  const from = now - span.ms;
  const plot = Math.max(1, width - CHART.left - CHART.right);
  const tx = (at: number) => CHART.left + Math.max(0, Math.min(1, (at - from) / span.ms)) * plot;
  const ty = (v: number) => CHART.bottom - v * 1.12;
  const line = points
    .map((p, k) => `${k ? 'L' : 'M'}${tx(p.at).toFixed(1)},${ty(p.free * 100).toFixed(1)}`)
    .join(' ');
  const marks = layoutMarks(
    events.filter((e) => e.at >= from && e.at <= now + 60_000 && MARKS[e.type]),
    tx,
    width,
    text,
    measure,
  );
  const lines = [t.startAt, t.tightBelow, t.criticalBelow];
  const labelYs = axisLabels(lines.map((v) => ty(v * 100) + 4));
  const shown = open !== null ? marks[open] : undefined;
  return (
    <section className={a.card} aria-label="Memory timeline">
      <div className={a.cardH}>
        <h2>Memory in the {span.title}</h2>
        <div className={a.r}>
          lines at start {percent(t.startAt)}, tight {percent(t.tightBelow)}, critical{' '}
          {percent(t.criticalBelow)}
        </div>
      </div>
      <div className={a.timeline}>
        <div className={a.chart} ref={box} onMouseLeave={() => setOpen(null)}>
          {points.length ? (
            <svg
              width={width}
              height={CHART.height}
              viewBox={`0 0 ${width} ${CHART.height}`}
              role="img"
              aria-label={`Free memory over the ${span.title}`}
            >
              <rect
                x={CHART.left}
                y={ty(t.criticalBelow * 100)}
                width={plot}
                height={ty(0) - ty(t.criticalBelow * 100)}
                className={a.bandRed}
              />
              <rect
                x={CHART.left}
                y={ty(t.tightBelow * 100)}
                width={plot}
                height={ty(t.criticalBelow * 100) - ty(t.tightBelow * 100)}
                className={a.bandYellow}
              />
              {lines.map((v, i) => (
                <g key={`${i}:${v}`}>
                  <line
                    x1={CHART.left}
                    x2={CHART.left + plot}
                    y1={ty(v * 100)}
                    y2={ty(v * 100)}
                    className={a.grid}
                  />
                  <text x={CHART.left - 8} y={labelYs[i]} className={a.axis} textAnchor="end">
                    {percent(v)}
                  </text>
                </g>
              ))}
              {points.length > 1 ? (
                <path
                  d={`${line} L${tx(points.at(-1)!.at)},${CHART.bottom} L${tx(points[0]!.at)},${CHART.bottom} Z`}
                  className={a.area}
                />
              ) : null}
              <path d={line} className={a.line} />
              {marks.map((m, k) => {
                const y = CHART.lanes[m.lane]!;
                const n = m.events.length;
                const what =
                  n > 1
                    ? `${n} events: ${m.events.map(text).join('; ')}`
                    : `${clock(m.events[0]!.at)} ${text(m.events[0]!)}`;
                return (
                  <g
                    key={m.events[0]!.seq}
                    className={a.mark}
                    style={{ ['--tone' as string]: `var(--${m.tone})` }}
                    tabIndex={0}
                    role="button"
                    aria-label={what}
                    aria-expanded={open === k}
                    onMouseEnter={() => setOpen(k)}
                    onFocus={() => setOpen(k)}
                    onBlur={() => setOpen(null)}
                  >
                    <line x1={m.x} x2={m.x} y1={y} y2={CHART.bottom} className={a.markLine} />
                    {n > 1 ? (
                      <>
                        <rect
                          x={m.x - badgeWidth(n) / 2}
                          y={y - 9}
                          width={badgeWidth(n)}
                          height={18}
                          rx={9}
                          className={a.markBadge}
                        />
                        <text x={m.x} y={y + 4} className={a.markCount} textAnchor="middle">
                          {countText(n)}
                        </text>
                      </>
                    ) : (
                      <circle cx={m.x} cy={y} r={4} className={a.markDot} />
                    )}
                    {/* A wider target than the dot, for the pointer. */}
                    <rect
                      x={m.x - 10}
                      y={y - 10}
                      width={20}
                      height={CHART.bottom - y + 10}
                      className={a.markHit}
                    />
                    {m.label ? (
                      <text x={m.label.x} y={y + 4} className={a.markText} textAnchor={m.label.anchor}>
                        {m.label.text}
                      </text>
                    ) : null}
                  </g>
                );
              })}
              <text x={CHART.left} y={144} className={a.axis}>
                {span.since}
              </text>
              <text x={CHART.left + plot} y={144} className={a.axis} textAnchor="end">
                now
              </text>
            </svg>
          ) : (
            <p className={a.emptyLine}>Readings show here once the engine has run for a few seconds.</p>
          )}
          {shown ? (
            <div
              className={a.markList}
              role="tooltip"
              style={{
                top: CHART.lanes[shown.lane]! + 22,
                ...(shown.x > width / 2 ? { right: width - shown.x - 12 } : { left: shown.x - 12 }),
              }}
            >
              {shown.events
                .slice(-LIST_MAX)
                .reverse()
                .map((e) => (
                  <div key={e.seq} className={a.markRow}>
                    <i style={{ background: `var(--${toneOf(e)})` }} />
                    <span className={a.markAt}>{clock(e.at)}</span>
                    <span>{text(e)}</span>
                  </div>
                ))}
              {shown.events.length > LIST_MAX ? (
                <div className={a.markMore}>{shown.events.length - LIST_MAX} earlier</div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
