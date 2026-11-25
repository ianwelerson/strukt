/**
 * Spaces today, on Home's Overview: one lane per open space, its day so far as stretches of
 * working, waiting on you, in review and paused for memory, with a line at now. A lane opens
 * its space.
 */
import { Panel } from '@strukt/ui-kit';
import type { CSSProperties } from 'react';
import type { Project, Space } from '../data/sample';
import { StatePill, stateWordOf } from './StatePill';
import { ProjectAvatar } from '../shell/Avatar';
import styles from './SpacesToday.module.css';
import type { DayKind, SpacesToday as Today } from './types';

const HOUR = 3_600_000;

/** The legend, in the order the board reads it. */
const LEGEND: { kind: DayKind; label: string }[] = [
  { kind: 'run', label: 'Working' },
  { kind: 'ask', label: 'Needs you' },
  { kind: 'rev', label: 'In review' },
  { kind: 'pause', label: 'Paused for memory' },
];

const KIND_LABEL: Record<DayKind, string> = {
  run: 'working',
  ask: 'needs you',
  rev: 'in review',
  pause: 'paused for memory',
};

const clock = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/**
 * The stretch of the day the lanes show: from 9:00 (or eight hours back once it is late), or
 * earlier when work started earlier, to 17:00, or an hour past now once it is later. A space that
 * waited on you since last night doesn't pull the start back to midnight.
 */
export function dayWindow(today: Today): { from: number; to: number; ticks: number[] } {
  // From 9:00, or the last 8 hours once it is late, or earlier when work started earlier.
  const start = Math.max(today.from + 9 * HOUR, today.to - 8 * HOUR);
  const busy = today.spaces.flatMap((s) => s.stretches.filter((x) => x.kind !== 'ask').map((x) => x.from));
  const first = Math.min(start, ...busy);
  const from = Math.max(today.from, Math.floor((first - today.from) / HOUR) * HOUR + today.from);
  const to = Math.min(
    today.from + 24 * HOUR,
    Math.max(today.from + 17 * HOUR, Math.ceil((today.to + HOUR - today.from) / HOUR) * HOUR + today.from),
  );
  const hours = Math.round((to - from) / HOUR);
  const step = Math.max(1, Math.ceil(hours / 4));
  const ticks: number[] = [];
  for (let h = 0; h <= hours; h += step) ticks.push(from + h * HOUR);
  return { from, to, ticks };
}

export function SpacesToday({
  today,
  spaces,
  project,
  onOpen,
}: {
  today: Today;
  spaces: Space[];
  project: (id: string) => Project | undefined;
  onOpen: (spaceId: string) => void;
}) {
  const win = dayWindow(today);
  const span = win.to - win.from;
  const pct = (at: number) => `${((Math.min(Math.max(at, win.from), win.to) - win.from) / span) * 100}%`;
  const days = new Map(today.spaces.map((d) => [d.spaceId, d.stretches]));
  const lanes = spaces.filter((s) => s.status !== 'done');
  return (
    <Panel
      title="Spaces today"
      count={lanes.length}
      right={
        <span className={styles.legend}>
          {LEGEND.map((l) => (
            <span key={l.kind} className={styles.key}>
              <i className={styles[l.kind]} aria-hidden="true" />
              {l.label}
            </span>
          ))}
        </span>
      }
      fill
      aria-label="Spaces today"
    >
      <div className={styles.lanes}>
        {lanes.map((s) => {
          const p = project(s.projectId);
          const stretches = (days.get(s.id) ?? []).filter((x) => x.to > win.from);
          const said = stretches.length
            ? stretches.map((x) => `${KIND_LABEL[x.kind]} ${clock(x.from)} to ${clock(x.to)}`).join(', ')
            : 'nothing yet today';
          return (
            <button
              key={s.id}
              type="button"
              className={styles.lane}
              aria-label={`${s.title}, ${stateWordOf(s)}. Today: ${said}`}
              onClick={() => onOpen(s.id)}
            >
              <span className={styles.name}>
                {p ? <ProjectAvatar project={p} size={20} /> : null}
                <span className={styles.title}>{s.title}</span>
              </span>
              <span className={styles.bars} aria-hidden="true">
                {stretches.map((x) => (
                  <span
                    key={`${x.kind}${x.from}`}
                    className={`${styles.bar} ${styles[x.kind]}`}
                    style={
                      { left: pct(x.from), width: `calc(${pct(x.to)} - ${pct(x.from)})` } as CSSProperties
                    }
                  />
                ))}
                <span className={styles.now} style={{ left: pct(today.to) }} />
              </span>
              <span className={styles.state}>
                <StatePill space={s} />
              </span>
            </button>
          );
        })}
      </div>
      <div className={styles.axis} aria-hidden="true">
        <span />
        <span className={styles.ticks}>
          {win.ticks.map((t) => (
            <span key={t} style={{ left: pct(t) }}>
              {new Date(t).toLocaleTimeString(undefined, { hour: 'numeric' })}
            </span>
          ))}
        </span>
        <span />
      </div>
    </Panel>
  );
}
