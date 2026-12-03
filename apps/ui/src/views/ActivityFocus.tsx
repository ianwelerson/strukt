import { useEffect, useState } from 'react';
import { hoursText, loadTimeRange, type TimeRange } from '../data/activity';
import a from './Activity.module.css';
import u from './Usage.module.css';

const dayLabel = (day: number) =>
  new Date(day).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });

/** Focus time per day over the last week: Today's focus blocks, newest first. */
export function ActivityFocus({ source }: { source: string }) {
  const [range, setRange] = useState<TimeRange | null>(null);
  useEffect(() => {
    let off = false;
    void loadTimeRange(7)
      .then((r) => !off && setRange(r))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [source]);
  if (!range) return null;
  const days = [...range.byDay].reverse();
  const max = Math.max(...days.map((d) => d.focusMinutes), 1);
  return (
    <section className={a.card} aria-label="Focus time">
      <div className={a.cardH}>
        <h2>Focus</h2>
        <span className={a.hsub}>
          {range.focusMinutes ? `${hoursText(range.focusMinutes)} in 7 days` : ''}
        </span>
      </div>
      {range.focusMinutes ? (
        <div>
          {days.map((d) => (
            <div key={d.day} className={u.ul}>
              <span className={u.nm}>{dayLabel(d.day)}</span>
              <span className={u.ubar}>
                <i style={{ width: `${(d.focusMinutes / max) * 100}%` }} />
              </span>
              <b>{d.focusMinutes ? hoursText(d.focusMinutes) : '—'}</b>
            </div>
          ))}
        </div>
      ) : (
        <p className={a.emptyLine}>No focus yet. Start one from Today with Focus for 50 min.</p>
      )}
    </section>
  );
}
