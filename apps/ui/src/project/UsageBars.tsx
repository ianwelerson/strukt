/**
 * AI cost per day as stacked thin columns, one color per model (the mock's bar widget):
 * 2 px gaps, rounded data ends, a value on hover, a y axis with round steps.
 */
import { Tooltip } from '@strukt/ui-kit';
import type { CSSProperties } from 'react';
import styles from './Project.module.css';

export interface BarSeries {
  name: string;
  values: number[];
}

/** The four chart series colors (theme tokens), in order. */
export const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];

function niceStep(x: number) {
  const p = Math.pow(10, Math.floor(Math.log10(x || 1)));
  const f = x / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

export function yTicks(max: number): number[] {
  const step = niceStep(max / 3);
  const out: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += step) out.push(v);
  if (out[out.length - 1]! < max) out.push(out[out.length - 1]! + step);
  return out;
}

export const usd = (v: number) => (v >= 10 ? `$${Math.round(v)}` : `$${v.toFixed(v >= 1 ? 1 : 2)}`);

export function UsageBars({
  labels,
  series,
  format = usd,
  label,
  empty,
}: {
  labels: string[];
  series: BarSeries[];
  format?: (v: number) => string;
  label: string;
  empty: string;
}) {
  const n = labels.length;
  const totals = labels.map((_, i) => series.reduce((t, s) => t + (s.values[i] ?? 0), 0));
  if (!totals.some((v) => v > 0)) return <div className={styles.wdEmpty}>{empty}</div>;
  const ticks = yTicks(Math.max(...totals));
  const top = ticks[ticks.length - 1]!;
  const every = Math.ceil(n / 7);
  return (
    <div className={styles.plot} role="img" aria-label={label}>
      <div className={styles.yax} aria-hidden>
        {ticks.map((t) => (
          <span key={t} style={{ bottom: `${(t / top) * 100}%` }}>
            {format(t)}
          </span>
        ))}
      </div>
      <div className={styles.grid}>
        {ticks.map((t) => (
          <u key={t} style={{ bottom: `${(t / top) * 100}%` }} />
        ))}
        <div className={styles.bars} style={{ '--n': n } as CSSProperties}>
          {labels.map((lab, i) => (
            <Tooltip
              key={i}
              content={`${lab}: ${series.map((s) => `${s.name} ${format(s.values[i] ?? 0)}`).join(', ')}`}
            >
              <div className={styles.bc} tabIndex={-1}>
                <div className={styles.bs}>
                  {series
                    .map((s, k) =>
                      (s.values[i] ?? 0) > 0 ? (
                        <i
                          key={s.name}
                          style={{
                            height: `${((s.values[i] ?? 0) / top) * 100}%`,
                            background: SERIES[k % 4],
                          }}
                        />
                      ) : null,
                    )
                    .reverse()}
                </div>
              </div>
            </Tooltip>
          ))}
        </div>
      </div>
      {/* Each label spans the days up to the next one, so it never runs into its neighbor. */}
      <div className={styles.xax} style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }} aria-hidden>
        {labels.map((l, i) =>
          i % every === 0 ? (
            <span key={i} style={{ gridColumn: `${i + 1} / span ${Math.min(every, n - i)}` }}>
              {l}
            </span>
          ) : null,
        )}
      </div>
    </div>
  );
}
