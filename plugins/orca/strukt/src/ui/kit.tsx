// What the engine's frames share (the board and the Memory panel): Orca's theme, a tooltip, the
// memory charts, and the phase stepper with what each phase does on hover.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  REQUIREMENT_HINT,
  REQUIREMENT_LABEL,
  PHASE_SUMMARY,
  phaseKindOf,
  type RequirementId,
} from '@strukt/shared/browser';
import { DEFAULT_THRESHOLDS } from '@strukt/governor/levels';
import { FREEZE_EVERY_MS, FREEZE_MIN_BYTES, KILL_AFTER_MS, RESUME_AFTER_MS } from '@strukt/governor/freeze';
import type { OrcaFrameApi } from 'orca/frame';
import type { Level, MemorySample, MemoryView, SlotPace, SpaceView } from '../protocol';

export const orca = (window as unknown as { orca: OrcaFrameApi }).orca;

/** Strukt's UI kit switches on data-theme; Orca marks <html> light or dark. */
export function syncTheme() {
  document.documentElement.dataset.theme = document.documentElement.classList.contains('light')
    ? 'light'
    : 'dark';
}

// The governor's default levels (Strukt's `DEFAULT_THRESHOLDS`), as free-memory shares.
export const T = {
  startAt: DEFAULT_THRESHOLDS.startAt,
  tight: DEFAULT_THRESHOLDS.tightBelow,
  critical: DEFAULT_THRESHOLDS.criticalBelow,
  emergency: DEFAULT_THRESHOLDS.emergencyBelow,
};
const secs = (ms: number) => `${Math.round(ms / 1000)} s`;
const KILL = secs(KILL_AFTER_MS);
const RESUME = secs(RESUME_AFTER_MS);
const EVERY = secs(FREEZE_EVERY_MS);
/** Strukt's HUNG_AFTER_MS (packages/governor/src/runtime.ts), checked by the engine's tests. */
export const HUNG_AFTER_MS = 15 * 60_000;
const HUNG = `${HUNG_AFTER_MS / 60_000} minutes`;
export type Levels = typeof T;
/** Your levels from the view, in the charts' shape; Strukt's defaults when they're out of order. */
export const levelsOf = (m: MemoryView): Levels =>
  m.levels.issues.length
    ? T
    : {
        startAt: m.levels.startAt,
        tight: m.levels.tightBelow,
        critical: m.levels.criticalBelow,
        emergency: m.levels.emergencyBelow,
      };
export const LEVEL: Record<Level, { text: string; tone: string; help: string }> = {
  ok: { text: 'OK', tone: 'ok', help: 'Enough free memory. The queue starts work when a slot is free.' },
  tight: {
    text: 'Tight',
    tone: 'warn',
    help: 'Free memory went below the Tight level. It stays Tight until memory is clearly back above it, so it doesn’t flap. New work waits until memory is back above the start line.',
  },
  critical: {
    text: 'Critical',
    tone: 'bad',
    help: 'Free memory went below the Critical level, or macOS reports high pressure. The heaviest tool runs are paused until memory is clearly back.',
  },
  emergency: {
    text: 'Emergency',
    tone: 'bad',
    help: `Below the Emergency level, or high pressure with heavy swap. Paused runs are stopped after ${KILL}.`,
  },
};

export const pct = (v: number) => `${Math.round(v * 100)}%`;
export const gb = (b: number) =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`;
export const ago = (t: number) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

// ---------------------------------------------------------------------------------- tooltip

/**
 * A tooltip on hover and keyboard focus. It sits above its target, or below when there's no room,
 * and stays inside the window. It renders at the page's root: a section with a transform (its
 * entrance animation leaves one) would otherwise become what `position: fixed` measures from.
 */
export function Tip({
  content,
  children,
  block = false,
}: {
  content: ReactNode;
  children: ReactNode;
  block?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);
  // Where the pointer came in, so a tip on a wide target (a bar segment) opens beside it.
  const pointerX = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!open || !anchor.current || !tip.current) return;
    // An anchor laid out with `display: contents` has no box of its own: measure what it wraps.
    let a = anchor.current.getBoundingClientRect();
    const inner = anchor.current.firstElementChild;
    if (!a.width && !a.height && inner) a = inner.getBoundingClientRect();
    const t = tip.current.getBoundingClientRect();
    const below = a.top - t.height - 8 < 4;
    const x = pointerX.current ?? a.left + a.width / 2;
    const center = Math.min(a.right, Math.max(a.left, x));
    const left = Math.min(window.innerWidth - t.width - 8, Math.max(8, center - t.width / 2));
    setPos({ left, top: below ? a.bottom + 8 : a.top - t.height - 8, below });
  }, [open]);
  useEffect(() => {
    if (!open) setPos(null);
  }, [open]);
  return (
    <span
      ref={anchor}
      className={block ? 'tip-anchor block' : 'tip-anchor'}
      onMouseEnter={(e) => {
        pointerX.current = e.clientX;
        setOpen(true);
      }}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => {
        pointerX.current = null;
        setOpen(true);
      }}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open
        ? createPortal(
            <div
              ref={tip}
              role="tooltip"
              className="tip-box"
              style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

/** A small "?" that explains the thing beside it. */
export function Help({ children }: { children: ReactNode }) {
  return (
    <Tip content={children}>
      <span className="help" tabIndex={0} aria-label="What is this?">
        ?
      </span>
    </Tip>
  );
}

// ---------------------------------------------------------------------------------- phases

const gateLabel = (g: string) => REQUIREMENT_LABEL[g as RequirementId] ?? g;
const gateHint = (g: string) => REQUIREMENT_HINT[g as RequirementId] ?? '';

/** What a phase does, its instructions and its requirements, as a tooltip. */
export function PhaseTip({
  name,
  instructions,
  requirements,
  state,
}: {
  name: string;
  instructions?: string;
  requirements: string[];
  state?: string;
}) {
  const kind = phaseKindOf(name);
  return (
    <div className="phase-tip">
      <div className="pt-head">
        <b>{name}</b>
        {state ? <span>{state}</span> : null}
      </div>
      <p>{PHASE_SUMMARY[kind]}</p>
      {instructions?.trim() ? (
        <>
          <div className="pt-label">Your instructions</div>
          <p className="pt-quote">
            {instructions.trim().length > 220 ? `${instructions.trim().slice(0, 220)}…` : instructions.trim()}
          </p>
        </>
      ) : null}
      {requirements.length ? (
        <>
          <div className="pt-label">Must pass before the next phase</div>
          <ul>
            {requirements.map((g) => (
              <li key={g}>
                <b>{gateLabel(g)}</b> {gateHint(g)}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

const STATE_TEXT: Record<string, string> = {
  done: 'Done',
  current: 'Now',
  todo: 'Next',
  skipped: 'Skipped in Fast',
};

/** One segment per phase; the current one stands out. Hover or focus a phase to see what it does. */
export function Phases({ phases }: { phases: SpaceView['phases'] }) {
  if (!phases.length) return null;
  const at = phases.findIndex((p) => p.status === 'current');
  return (
    <div className="phases" aria-label={`Phase ${at + 1} of ${phases.length}`}>
      {phases.map((p) => (
        <Tip
          key={p.id}
          block
          content={
            <PhaseTip
              name={p.name}
              state={STATE_TEXT[p.status]}
              instructions={p.instructions}
              requirements={p.requirements ?? []}
            />
          }
        >
          <div className={`ph ${p.status}`} tabIndex={0}>
            <span className="bar" />
            <span className="name">{p.name}</span>
          </div>
        </Tip>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------- charts

/** A half-circle gauge of free memory, its arc split at the governor's levels. */
export function Gauge({
  free,
  level,
  size = 180,
  t = T,
}: {
  free: number;
  level: Level;
  size?: number;
  t?: Levels;
}) {
  const r = 70;
  const cx = 90;
  const cy = 86;
  const pt = (v: number) => {
    const a = Math.PI * (1 - v);
    return [cx + r * Math.cos(a), cy - r * Math.sin(a)] as const;
  };
  const arc = (a: number, b: number) => {
    const [x1, y1] = pt(a);
    const [x2, y2] = pt(b);
    return `M${x1.toFixed(2)},${y1.toFixed(2)} A${r},${r} 0 0 1 ${x2.toFixed(2)},${y2.toFixed(2)}`;
  };
  const v = Math.min(1, Math.max(0, free));
  const [mx, my] = pt(v);
  return (
    <svg
      className="gauge"
      viewBox="0 0 180 100"
      width={size}
      height={(size * 100) / 180}
      role="img"
      aria-label={`${pct(free)} of memory free, level ${LEVEL[level].text}`}
    >
      <path d={arc(0, t.critical)} className="g-zone bad" />
      <path d={arc(t.critical, t.tight)} className="g-zone warn" />
      <path d={arc(t.tight, 1)} className="g-zone ok" />
      <path d={arc(0, v)} className={`g-fill ${LEVEL[level].tone}`} />
      <circle cx={mx} cy={my} r="5" className={`g-dot ${LEVEL[level].tone}`} />
      <text x={cx} y={cy - 14} className="g-value">
        {pct(free)}
      </text>
      <text x={cx} y={cy + 4} className="g-sub">
        free
      </text>
    </svg>
  );
}

const SPACE_COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'];
export const spaceColor = (i: number) => SPACE_COLORS[i % SPACE_COLORS.length]!;

/** Where the memory goes: each Strukt space, everything else, and what's free, as one bar. */
export function Breakdown({ m }: { m: MemoryView }) {
  const total = m.totalBytes || 1;
  const freeBytes = m.free * total;
  const spaces = [...m.spaces].sort((a, b) => b.bytes - a.bytes);
  const ours = spaces.reduce((n, s) => n + s.bytes, 0);
  const other = Math.max(0, total - freeBytes - ours);
  // VS Code servers that belong to a workspace are counted there, not twice.
  const strukt = Math.max(0, m.struktBytes - spaces.reduce((n, s) => n + s.editorBytes, 0));
  const parts = [
    ...spaces.map((s, i) => ({ key: s.workspaceId, label: s.title, bytes: s.bytes, color: spaceColor(i) })),
    { key: 'strukt', label: 'Strukt and VS Code servers', bytes: strukt, color: 'var(--c-strukt, #8b8fa3)' },
    {
      key: 'other',
      label: 'Other apps and macOS',
      bytes: Math.max(0, other - strukt),
      color: 'var(--c-other)',
    },
    { key: 'free', label: 'Free', bytes: freeBytes, color: 'var(--c-free)' },
  ].filter((p) => p.bytes > 0);
  return (
    <div className="breakdown">
      <div
        className="bd-bar"
        role="img"
        aria-label={parts.map((p) => `${p.label} ${gb(p.bytes)}`).join(', ')}
      >
        {parts.map((p) => (
          <Tip key={p.key} content={<span>{`${p.label}: ${gb(p.bytes)}, ${pct(p.bytes / total)}`}</span>}>
            <span className="bd-seg" style={{ width: `${(p.bytes / total) * 100}%`, background: p.color }} />
          </Tip>
        ))}
      </div>
      <ul className="bd-legend">
        {parts.map((p) => (
          <li key={p.key}>
            <span className="sw" style={{ background: p.color }} />
            <span className="lbl">{p.label}</span>
            <span className="num">{gb(p.bytes)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Free memory over time with its axes: the governor's tight and critical bands, the line new work
 * starts above, a level strip under it, and the reading under the pointer.
 */
export function FreeChart({
  samples,
  height = 160,
  t = T,
  marks = [],
}: {
  samples: MemorySample[];
  height?: number;
  t?: Levels;
  marks?: { at: number; text: string; type: string }[];
}) {
  const W = 640;
  const H = height;
  const [hover, setHover] = useState<number | null>(null);
  if (samples.length < 2)
    return (
      <div className="chart-empty" style={{ height: height + 24 }}>
        Collecting readings. The chart fills over the next minutes.
      </div>
    );
  const t0 = samples[0]!.at;
  const t1 = samples.at(-1)!.at;
  const span = Math.max(1, t1 - t0);
  const x = (t: number) => ((t - t0) / span) * W;
  const y = (v: number) => H - Math.min(1, Math.max(0, v)) * H;
  const line = samples
    .map((s, i) => `${i ? 'L' : 'M'}${x(s.at).toFixed(1)},${y(s.free).toFixed(1)}`)
    .join('');
  const h = hover !== null ? samples[hover] : null;
  const minutes = Math.round(span / 60_000);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const xt = [0, 1 / 3, 2 / 3, 1];
  return (
    <div className="fchart">
      <div className="y-axis" style={{ height: H }}>
        {ticks.map((t) => (
          <span key={t} style={{ top: `${(1 - t) * 100}%` }}>
            {pct(t)}
          </span>
        ))}
      </div>
      <div className="plot">
        <div className="chart" style={{ height: H }}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`Free memory over the last ${minutes} minutes, now ${pct(samples.at(-1)!.free)}`}
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const at = t0 + ((e.clientX - r.left) / r.width) * span;
              let best = 0;
              samples.forEach((s, i) => Math.abs(s.at - at) < Math.abs(samples[best]!.at - at) && (best = i));
              setHover(best);
            }}
            onMouseLeave={() => setHover(null)}
          >
            {ticks.map((t) => (
              <line
                key={t}
                x1="0"
                x2={W}
                y1={y(t)}
                y2={y(t)}
                className="grid"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <rect x="0" y={y(t.tight)} width={W} height={y(t.critical) - y(t.tight)} className="band warn" />
            <rect x="0" y={y(t.critical)} width={W} height={H - y(t.critical)} className="band bad" />
            <line
              x1="0"
              x2={W}
              y1={y(t.startAt)}
              y2={y(t.startAt)}
              className="rule"
              vectorEffect="non-scaling-stroke"
            />
            <path d={`${line}L${W},${H}L0,${H}Z`} className="area" />
            <path d={line} className="line" vectorEffect="non-scaling-stroke" />
            {h ? (
              <line
                x1={x(h.at)}
                x2={x(h.at)}
                y1="0"
                y2={H}
                className="cursor"
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
            {marks
              .filter((mk) => mk.at >= t0 && mk.at <= t1)
              .map((mk) => (
                <line
                  key={`${mk.at}${mk.type}`}
                  x1={x(mk.at)}
                  x2={x(mk.at)}
                  y1="0"
                  y2={H}
                  className={`mark ${mk.type.replace('governor.', '')}`}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
          </svg>
          {marks
            .filter((mk) => mk.at >= t0 && mk.at <= t1)
            .map((mk) => (
              <Tip
                key={`p${mk.at}${mk.type}`}
                content={
                  <span>{`${new Date(mk.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: ${mk.text}`}</span>
                }
              >
                <span
                  className={`mark-pin ${mk.type.replace('governor.', '')}`}
                  style={{ left: `${(x(mk.at) / W) * 100}%` }}
                  tabIndex={0}
                  aria-label={mk.text}
                />
              </Tip>
            ))}
          <span className="rule-label" style={{ top: `${(1 - t.startAt) * 100}%` }}>
            New work starts above
          </span>
          {h ? (
            <div
              className="readout"
              style={{
                left: `${(x(h.at) / W) * 100}%`,
                transform: `translateX(${x(h.at) / W > 0.8 ? '-100%' : x(h.at) / W < 0.2 ? '0' : '-50%'})`,
              }}
            >
              <b>{`${pct(h.free)} free`}</b>
              <span>{`${new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, ${LEVEL[h.level].text}, swap ${pct(h.swap)}`}</span>
            </div>
          ) : null}
        </div>
        <div className="levels" aria-hidden="true">
          {samples.map((s, i) => (
            <span
              key={s.at}
              className={LEVEL[s.level].tone}
              style={{
                left: `${(x(s.at) / W) * 100}%`,
                width: `${((x(samples[i + 1]?.at ?? s.at) - x(s.at)) / W) * 100 + 0.2}%`,
              }}
            />
          ))}
        </div>
        <div className="x-axis">
          {xt.map((t) => (
            <span key={t} style={{ left: `${t * 100}%` }}>
              {t === 1 ? 'now' : agoSpan((1 - t) * span)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

const agoSpan = (ms: number) =>
  ms < 90_000
    ? `${Math.round(ms / 1000)} s ago`
    : ms < 90 * 60_000
      ? `${Math.round(ms / 60_000)} min ago`
      : `${Math.round(ms / 3_600_000)} h ago`;

/** A bare sparkline for a stat tile. */
export function Spark({ values, max = 1 }: { values: number[]; max?: number }) {
  if (values.length < 2) return <div className="spark" />;
  const W = 120;
  const H = 28;
  const d = values
    .map(
      (v, i) =>
        `${i ? 'L' : 'M'}${((i / (values.length - 1)) * W).toFixed(1)},${(H - (Math.min(v, max) / max) * H).toFixed(1)}`,
    )
    .join('');
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={`${d}L${W},${H}L0,${H}Z`} className="area" />
      <path d={d} className="line" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function Meter({ value, tone = 'accent', color }: { value: number; tone?: string; color?: string }) {
  return (
    <div className="meter" role="presentation">
      <div
        className={`fill ${tone}`}
        style={{ width: pct(Math.min(1, Math.max(0, value))), ...(color ? { background: color } : {}) }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------- memory

/** Agent slots as pips: filled for each running agent. */
export function Slots({ used, capacity }: { used: number; capacity: number }) {
  return (
    <div className="pips" aria-label={`${used} of ${capacity} agent slots in use`}>
      {Array.from({ length: Math.max(capacity, used) }, (_, i) => (
        <span key={i} className={i < used ? (i >= capacity ? 'pip over' : 'pip on') : 'pip'} />
      ))}
    </div>
  );
}

/**
 * How much work runs at once: the work slots. Auto lets memory decide, up to a ceiling; Fixed is a
 * set number. Saved to the plugin's settings (the same as Settings › Plugins › Strukt).
 */
/**
 * A number with − and + around it, typed or stepped, in one box the height of a dropdown.
 * With `none`, 0 shows as that word (a per-project limit of its own that isn't set).
 */
export function Stepper({
  value,
  min,
  max,
  onChange,
  label,
  none,
  unit,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  label: string;
  none?: string;
  unit?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(value === 0 && none ? '' : String(value)), [value, none]);
  const commit = (raw: string) => {
    const n = raw.trim() === '' && none ? 0 : Math.round(Number(raw));
    if (!Number.isFinite(n)) return setText(value === 0 && none ? '' : String(value));
    const v = Math.min(max, Math.max(min, n));
    setText(v === 0 && none ? '' : String(v));
    if (v !== value) onChange(v);
  };
  return (
    <div className="stepbox" role="group" aria-label={label}>
      <button
        type="button"
        aria-label={`Fewer: ${label}`}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
      >
        −
      </button>
      <input
        inputMode="numeric"
        aria-label={label}
        value={text}
        placeholder={none}
        onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, ''))}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
          if (e.key === 'ArrowUp') onChange(Math.min(max, value + 1));
          if (e.key === 'ArrowDown') onChange(Math.max(min, value - 1));
        }}
      />
      <span className="stepbox-unit">{unit ?? ''}</span>
      <button
        type="button"
        aria-label={`More: ${label}`}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        +
      </button>
    </div>
  );
}

/**
 * How much works at once, in one fixed layout: how work is paced (a dropdown whose words say what
 * each choice does), the number at once and sub-agents per workspace (steppers), and each
 * project's own limit, a stepper that goes up to the number at once.
 */
export function SlotsControl({ m }: { m: MemoryView }) {
  // What you just picked shows at once; the engine's answer replaces it when it comes back.
  const [mine, setMine] = useState<{
    pace?: SlotPace;
    count?: number;
    sub?: number;
    caps: Record<string, number>;
  }>({ caps: {} });
  const [saving, setSaving] = useState<'saving' | 'saved' | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // The engine caught up: drop what was shown ahead of it.
    setMine((x) => ({
      ...(x.pace !== undefined && x.pace !== m.slots.pace ? { pace: x.pace } : {}),
      ...(x.count !== undefined && x.count !== m.slots.count ? { count: x.count } : {}),
      ...(x.sub !== undefined && x.sub !== m.subAgents.max ? { sub: x.sub } : {}),
      caps: Object.fromEntries(
        Object.entries(x.caps).filter(([id, v]) => m.projects.find((p) => p.id === id)?.cap !== v),
      ),
    }));
  }, [m]);
  const send = (p: Promise<unknown>) => {
    setSaving('saving');
    void p
      .then(() => {
        setSaving('saved');
        if (savedTimer.current) clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaving(null), 1500);
      })
      .catch(() => setSaving(null));
  };
  const s = {
    ...m.slots,
    ...(mine.pace !== undefined ? { pace: mine.pace } : {}),
    ...(mine.count !== undefined ? { count: mine.count } : {}),
  };
  const subMax = mine.sub ?? m.subAgents.max;
  const capOf = (id: string, cap: number) => mine.caps[id] ?? cap;
  const set = (v: { pace?: SlotPace; count?: number }) => {
    setMine((x) => ({ ...x, ...v }));
    send(orca.plugin.request('engine.setSlots', v));
  };
  const PACES: { value: SlotPace; label: string }[] = [
    { value: 'memory', label: 'Up to the number, fewer while memory is low' },
    { value: 'fixed', label: 'The number, new work waits while memory is low' },
    { value: 'slots', label: 'The number, whatever memory says' },
  ];
  return (
    <div className="slots-ctl">
      <div className="sc-head">
        <div>
          <h3>
            Work at the same time{' '}
            <Help>
              Each working agent takes a work slot, a Large one takes two. The queue starts the next item only
              when a slot is free. Up to the number: fewer run while memory is low. New work waits: the number
              runs, but nothing new starts until memory is back. Whatever memory says: memory is only watched.
            </Help>
          </h3>
          <p className="hint">
            {`${s.used} of ${s.capacity} slots in use now${m.heldBy ? `. Waits: ${m.heldBy}` : ''}`}
            {saving ? (
              <span className={`sc-saving ${saving}`} aria-live="polite">
                {saving === 'saving' ? 'Saving' : 'Saved'}
              </span>
            ) : null}
          </p>
        </div>
        <Slots used={s.used} capacity={s.capacity} />
      </div>
      <div className="sc-fields">
        <label className="sk-label">
          How work is paced
          <select
            className="sk-select"
            value={s.pace}
            onChange={(e) => set({ pace: e.target.value as SlotPace })}
          >
            {PACES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <div className="sk-label">
          The number at once
          <Stepper
            label="Work at once"
            value={s.count}
            min={1}
            max={16}
            onChange={(count) => set({ count })}
          />
        </div>
        <div className="sk-label">
          <span>
            Sub-agents{' '}
            <Help>
              Claude Code sub-agents at once in each workspace. Fewer when memory is tight (one), none at
              critical. 0 turns them off. A project can set its own in .strukt/project.json.
            </Help>
          </span>
          <Stepper
            label="Sub-agents per workspace"
            value={subMax}
            min={0}
            max={16}
            onChange={(max) => {
              setMine((x) => ({ ...x, sub: max }));
              send(orca.plugin.request('engine.setSubAgents', { max }));
            }}
          />
        </div>
      </div>
      {m.projects.length ? (
        <div className="sc-projects">
          <h4>
            Per project{' '}
            <Help>{`How many of the ${s.count} may be one project's at once. Any: no limit of its own. A project at its limit waits without holding up the others. Kept in the project's .strukt/project.json, so everyone on the project shares it, the same setting the Strukt app reads.`}</Help>
          </h4>
          {m.projects.map((p) => (
            <div key={p.id} className="sc-project">
              <span className="sc-project-name">
                <b>{p.name}</b>
                <small>{`${p.working} working now${capOf(p.id, p.cap) > s.count ? `, its limit of ${capOf(p.id, p.cap)} is above the ${s.count} at once` : ''}`}</small>
              </span>
              <div className="sc-project-cap">
                <Stepper
                  label={`At once in ${p.name}`}
                  value={Math.min(capOf(p.id, p.cap), s.count)}
                  min={0}
                  max={s.count}
                  none="Any"
                  onChange={(cap) => {
                    setMine((x) => ({ ...x, caps: { ...x.caps, [p.id]: cap } }));
                    send(orca.plugin.request('engine.setProjectCap', { projectId: p.id, cap }));
                  }}
                />
                <span className="hint">{`of ${s.count}`}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const LEVEL_ROWS = [
  {
    key: 'startAt',
    label: 'Base the next one on',
    unit: '% free',
    tone: 'ok',
    what: 'Auto adds work only at or above this much free memory.',
  },
  {
    key: 'tightBelow',
    label: 'Tight under',
    unit: '% free',
    tone: 'warn',
    what: 'Nothing new starts. The queue waits until memory is back above the start line.',
  },
  {
    key: 'criticalBelow',
    label: 'Critical under',
    unit: '% free',
    tone: 'bad',
    what: `The heaviest tool runs (tests, builds) are paused, one every ${EVERY}. Agents keep their session.`,
  },
  {
    key: 'emergencyBelow',
    label: 'Emergency under',
    unit: '% free',
    tone: 'bad',
    what: `Still this low ${KILL} later: the paused runs are stopped.`,
  },
  {
    key: 'swapAt',
    label: 'Swap matters from',
    unit: '% used',
    tone: 'bad',
    what: 'High system pressure plus this much swap is an emergency too.',
  },
] as const;
type LevelKey = (typeof LEVEL_ROWS)[number]['key'];

/**
 * The memory levels: where each starts and what Strukt does there. Saved to the plugin's settings,
 * checked with Strukt's own rule (they must stay in order).
 */
export function LevelsControl({ m }: { m: MemoryView }) {
  const fromView = (): Record<LevelKey, number> & { freezeMinMb: number } => ({
    startAt: Math.round(m.levels.startAt * 100),
    tightBelow: Math.round(m.levels.tightBelow * 100),
    criticalBelow: Math.round(m.levels.criticalBelow * 100),
    emergencyBelow: Math.round(m.levels.emergencyBelow * 100),
    swapAt: Math.round(m.levels.swapAt * 100),
    freezeMinMb: m.freezeMinMb,
  });
  const [draft, setDraft] = useState(fromView);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const base = fromView();
  const dirty = JSON.stringify(base) !== JSON.stringify(draft);
  const local = [
    draft.startAt > draft.tightBelow ? null : 'Start new work must be above Tight.',
    draft.tightBelow > draft.criticalBelow ? null : 'Tight must be above Critical.',
    draft.criticalBelow > draft.emergencyBelow ? null : 'Critical must be above Emergency.',
    draft.emergencyBelow > 0 ? null : 'Emergency must be above 0%.',
  ].filter(Boolean) as string[];
  const save = async () => {
    setError(null);
    try {
      await orca.plugin.request('engine.setLevels', draft);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const zones = [
    { from: 0, to: draft.emergencyBelow, cls: 'bad strong', label: 'Emergency' },
    { from: draft.emergencyBelow, to: draft.criticalBelow, cls: 'bad', label: 'Critical' },
    { from: draft.criticalBelow, to: draft.tightBelow, cls: 'warn', label: 'Tight' },
    { from: draft.tightBelow, to: 100, cls: 'ok', label: 'OK' },
  ];
  return (
    <div className="levels-ctl">
      <div className="sc-head">
        <div>
          <h3>
            Memory levels{' '}
            <Help>
              Each level is a share of this Mac’s memory that is free. Strukt acts more as memory gets lower.
              Levels change only after a small margin and a short hold, so a value near a line doesn’t flip
              back and forth.
            </Help>
          </h3>
          <p className="hint">
            {m.slots.pace === 'slots'
              ? 'Work at the same time ignores memory, so these levels are only shown.'
              : m.actOnPressure
                ? 'New work waits below the start line. Heavy runs pause at Critical.'
                : 'New work waits below the start line. Heavy runs aren’t paused: Strukt only says what it would do.'}
          </p>
        </div>
      </div>
      <div className="ladder" aria-hidden="true">
        {zones.map((z) => (
          <span
            key={z.label}
            className={`zone ${z.cls}`}
            style={{ left: `${z.from}%`, width: `${Math.max(0, z.to - z.from)}%` }}
          >
            {z.to - z.from >= 8 ? z.label : ''}
          </span>
        ))}
        <span className="start-mark" style={{ left: `${draft.startAt}%` }} />
        <span className="now-mark" style={{ left: `${Math.round(m.free * 100)}%` }} title="Free now" />
      </div>
      <div className="ladder-axis" aria-hidden="true">
        <span>0%</span>
        <span>{`Now ${pct(m.free)} free`}</span>
        <span>100%</span>
      </div>
      <div className="lv-rows">
        {LEVEL_ROWS.map((r) => (
          <label key={r.key} className="lv-row">
            <span className={`dot ${r.tone}`} />
            <span className="lv-name">{r.label}</span>
            <span className="lv-input">
              <input
                className="in num"
                type="number"
                min={1}
                max={100}
                value={draft[r.key]}
                onChange={(e) => setDraft({ ...draft, [r.key]: Number(e.target.value) })}
              />
              <span className="hint">{r.unit}</span>
            </span>
            <span className="lv-what">{r.what}</span>
          </label>
        ))}
        <label className="lv-row">
          <span className="dot mute" />
          <span className="lv-name">Smallest run to pause</span>
          <span className="lv-input">
            <input
              className="in num"
              type="number"
              min={50}
              max={4096}
              value={draft.freezeMinMb}
              onChange={(e) => setDraft({ ...draft, freezeMinMb: Number(e.target.value) })}
            />
            <span className="hint">MB</span>
          </span>
          <span className="lv-what">
            Under critical memory, smaller test runs and builds keep running: pausing them frees too little.
          </span>
        </label>
      </div>
      {m.levels.issues.length ? (
        <p className="err">{`Your saved levels are out of order, so Strukt uses its defaults. ${m.levels.issues.join(' ')}`}</p>
      ) : null}
      {local.length ? (
        <p className="err">{local.join(' ')}</p>
      ) : error ? (
        <p className="err">{error}</p>
      ) : null}
      <div className="lv-foot">
        <label className="check">
          <input
            type="checkbox"
            disabled={m.slots.pace === 'slots'}
            checked={m.actOnPressure && m.slots.pace !== 'slots'}
            onChange={(e) => void orca.plugin.request('engine.setActOnPressure', { on: e.target.checked })}
          />
          Act on memory pressure
          <Help>
            {m.slots.pace === 'slots'
              ? 'Off while Work at the same time ignores memory.'
              : `On, as in Strukt: at Critical the heaviest test runs and builds pause and the newest turn of the heaviest workspace is interrupted (its session stays), at Emergency paused runs stop, runs with no CPU for ${HUNG} stop, and leftovers of removed workspaces stop. Off: the Governor log says what it would have done. Your terminals are never touched.`}
          </Help>
        </label>
        <span style={{ flex: 1 }} />
        {saved ? <span className="okline">Saved</span> : null}
        <button className="btn ghost" disabled={!dirty} onClick={() => setDraft(base)}>
          Undo changes
        </button>
        <button
          className="btn ghost"
          onClick={() =>
            setDraft({
              startAt: Math.round(DEFAULT_THRESHOLDS.startAt * 100),
              tightBelow: Math.round(DEFAULT_THRESHOLDS.tightBelow * 100),
              criticalBelow: Math.round(DEFAULT_THRESHOLDS.criticalBelow * 100),
              emergencyBelow: Math.round(DEFAULT_THRESHOLDS.emergencyBelow * 100),
              swapAt: Math.round(DEFAULT_THRESHOLDS.emergencySwap * 100),
              freezeMinMb: FREEZE_MIN_BYTES / 1024 / 1024,
            })
          }
        >
          Strukt’s defaults
        </button>
        <button className="btn primary" disabled={!dirty || local.length > 0} onClick={() => void save()}>
          Save levels
        </button>
      </div>
    </div>
  );
}

/** The memory picture: level, gauge, where memory goes, the chart, each space, and the governor. */
const DEFAULT_WINDOW = 30 * 60_000;
const WINDOWS = [
  { ms: 15 * 60_000, label: '15 min' },
  { ms: DEFAULT_WINDOW, label: '30 min' },
  { ms: 60 * 60_000, label: '1 h' },
  { ms: 6 * 60 * 60_000, label: '6 h' },
  { ms: 24 * 60 * 60_000, label: '24 h' },
];

export function MemoryDetail({
  m,
  history,
  compact = false,
}: {
  m: MemoryView;
  history: MemorySample[];
  compact?: boolean;
}) {
  const [win, setWin] = useState(DEFAULT_WINDOW);
  const [line, setLine] = useState<{
    points: MemorySample[];
    marks: { at: number; text: string; type: string }[];
  } | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      void orca.plugin
        .request('engine.timeline', { windowMs: win })
        .then((r) => live && setLine(r))
        .catch(() => undefined);
    load();
    const t = setInterval(load, win > DEFAULT_WINDOW ? 60_000 : 15_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [win]);
  const lvl = LEVEL[m.level];
  const spaces = [...m.spaces].sort((a, b) => b.bytes - a.bytes);
  const biggest = Math.max(1, ...spaces.map((s) => s.bytes));
  return (
    <div className={compact ? 'memory compact' : 'memory wide'}>
      <section className="mem-sec mem-slots">
        <SlotsControl m={m} />
      </section>
      {compact ? (
        <button
          className="btn ghost wide"
          onClick={() => void orca.plugin.request('board.open', { tab: 'memory' })}
        >
          {`Memory levels: tight below ${pct(m.levels.tightBelow)}, critical below ${pct(m.levels.criticalBelow)}. Change`}
        </button>
      ) : (
        <section className="mem-sec mem-levels">
          <LevelsControl m={m} />
        </section>
      )}
      <div className="mem-top">
        <Gauge free={m.free} level={m.level} size={compact ? 150 : 190} t={levelsOf(m)} />
        <div className="mem-facts">
          <div className="fact">
            <span className="k">
              Level <Help>{lvl.help}</Help>
            </span>
            <span className={`chip ${lvl.tone}`}>{lvl.text}</span>
          </div>
          <div className="fact">
            <span className="k">
              Pressure{' '}
              <Help>What macOS reports. High pressure counts as critical even with memory free.</Help>
            </span>
            <span className="v">{m.pressure >= 4 ? 'High' : m.pressure >= 2 ? 'Raised' : 'Normal'}</span>
          </div>
          <div className="fact">
            <span className="k">Swap used</span>
            <span className="v">{pct(m.swap)}</span>
          </div>
          <div className="fact">
            <span className="k">
              VS Code servers{' '}
              <Help>
                At tight, idle VS Code servers sleep and one other stays warm. At critical, only the one
                you're in stays.
              </Help>
            </span>
            <span className="v">
              {m.editors.asleep
                ? m.editors.keptWarm
                  ? `Idle ones sleep, ${m.editors.keptWarm} kept warm`
                  : 'Idle ones sleep'
                : 'Awake'}
            </span>
          </div>
          <div className="fact">
            <span className="k">Queued</span>
            <span className="v">{m.heldBy ? `Waits: ${m.heldBy}` : 'Can start'}</span>
          </div>
        </div>
      </div>

      <section className="mem-sec mem-where">
        <h3>Where memory goes</h3>
        <Breakdown m={m} />
      </section>

      <section className="mem-sec mem-chart">
        <div className="sec-head">
          <h3>
            Free memory{' '}
            <Help>
              Shaded: the tight and critical levels. The dashed line is where new work may start again. Marks
              are what the governor did then. Kept 24 hours.
            </Help>
          </h3>
          <div className="seg small" role="radiogroup" aria-label="Time window">
            {WINDOWS.map((w) => (
              <button
                key={w.ms}
                role="radio"
                aria-checked={win === w.ms}
                className={win === w.ms ? 'on' : ''}
                onClick={() => setWin(w.ms)}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>
        <FreeChart
          samples={win === DEFAULT_WINDOW && !line ? history : (line?.points ?? history)}
          marks={line?.marks ?? m.actions}
          height={compact ? 110 : 300}
          t={levelsOf(m)}
        />
      </section>

      {m.frozen.length ? (
        <section className="mem-sec mem-frozen">
          <h3>
            Paused now{' '}
            <Help>
              Tool runs the governor paused to make room. They resume when memory has been OK for {RESUME}, or
              stop after {KILL} of emergency. Agents keep their session.
            </Help>
          </h3>
          <ul className="log">
            {m.frozen.map((f) => (
              <li key={`${f.workspaceId}${f.since}`}>
                <span className="when">{ago(f.since)}</span>
                {`${f.label} in ${f.title}, ${gb(f.bytes)}`}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {m.terminals.length ? (
        <section className="mem-sec mem-heavy">
          <h3>
            Heavy terminals{' '}
            <Help>
              Terminals and what runs in them (a dev server, a watcher) are never paused. A workspace is
              marked when its terminals use more than 10% of memory, 4% when tight.
            </Help>
          </h3>
          <ul className="usage">
            {m.terminals.map((t) => (
              <li key={t.workspaceId}>
                <div className="row">
                  <span className="name">{t.title}</span>
                  <span className="num">
                    {gb(t.bytes)}
                    <span className="chip warn small">{`over ${gb(t.limit)}`}</span>
                  </span>
                </div>
                <div className="meta">{t.processes.map((p) => `${p.name} ${gb(p.bytes)}`).join(', ')}</div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="mem-sec mem-spaces">
        <div className="sec-head">
          <h3>
            By workspace{' '}
            <Help>
              Everything Orca runs in a workspace: its agent, the tool runs the agent starts (the only part
              that may be paused), and your terminals. Workspaces Strukt doesn't follow count too.
            </Help>
          </h3>
          <label className="check">
            <input
              type="checkbox"
              checked={m.warnHeavyTerminals}
              onChange={(e) =>
                void orca.plugin.request('engine.setWarnHeavyTerminals', { on: e.target.checked })
              }
            />
            Mark heavy terminals
          </label>
        </div>
        {spaces.length ? (
          <ul className="usage">
            {spaces.map((u, i) => (
              <li key={u.workspaceId}>
                <div className="row">
                  <span className="name">
                    <span className="sw" style={{ background: spaceColor(i) }} />
                    {u.title}
                    {!u.followed ? <span className="chip small">not followed</span> : null}
                  </span>
                  <span className="num">
                    {gb(u.bytes)}
                    {u.frozen ? <span className="chip warn small">{`${u.frozen} paused`}</span> : null}
                  </span>
                </div>
                <Meter value={u.bytes / biggest} color={spaceColor(i)} />
                <div className="meta">
                  {[
                    u.agentBytes ? `agent ${gb(u.agentBytes)}` : null,
                    u.toolBytes ? `tool runs ${gb(u.toolBytes)}` : null,
                    u.terminalBytes ? `terminals ${gb(u.terminalBytes)}` : null,
                    u.editorBytes ? `VS Code ${gb(u.editorBytes)}` : null,
                    u.otherBytes ? `other ${gb(u.otherBytes)}` : null,
                    `CPU ${Math.round(u.cpu)}%`,
                    `${pct(u.bytes / (m.totalBytes || 1))} of this Mac`,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">Nothing runs in a workspace right now.</p>
        )}
      </section>

      <section className="mem-sec mem-gov">
        <h3>
          Governor{' '}
          <Help>
            {m.actOnPressure
              ? `Under pressure it pauses the heaviest tool run, stops it after ${KILL} of emergency, interrupts the newest turn at critical, stops runs hung for ${HUNG}, and puts idle VS Code servers to sleep.`
              : 'Watching only: it writes down what it would have done. Turn on Act on memory pressure under Memory levels.'}
          </Help>
        </h3>
        {m.actions.length ? (
          <ul className="log">
            {m.actions.slice(0, compact ? 3 : 10).map((a) => (
              <li key={`${a.at}${a.text}`}>
                <span className="when">{ago(a.at)}</span>
                {a.text}
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">
            {m.reader === 'running' ? 'Nothing to do so far.' : 'Memory can’t be read right now.'}
          </p>
        )}
      </section>
    </div>
  );
}
