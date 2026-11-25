import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ActivityEvent, GovernorStatus } from '../src/data/governor';
import { CHART, MemoryTimeline, axisLabels, fit, layoutMarks } from '../src/views/MemoryTimeline';

const measure = (s: string) => s.length * 6.4;
const event = (seq: number, at: number, type = 'governor.froze'): ActivityEvent => ({
  seq,
  at,
  type,
  subjectId: null,
  data: { label: `job ${seq}` },
});
const text = (e: ActivityEvent) => `Paused ${String(e.data.label)} after a long run`;
const WIDTH = 1000;
const x = (at: number) => CHART.left + (at / 1000) * (WIDTH - CHART.left - CHART.right);

/** Every label's box, by row: [left, right]. */
const boxes = (marks: ReturnType<typeof layoutMarks>) =>
  marks.flatMap((m) => {
    const r = m.events.length > 1 ? 9 : 4;
    const dot = { lane: m.lane, l: m.x - r, r: m.x + r };
    if (!m.label) return [dot];
    const w = measure(m.label.text);
    const label =
      m.label.anchor === 'start'
        ? { lane: m.lane, l: m.label.x, r: m.label.x + w }
        : { lane: m.lane, l: m.label.x - w, r: m.label.x };
    return [dot, label];
  });

describe('memory timeline layout', () => {
  // Dense: 200 events, bunched near the end as after a pressure spike.
  const dense = Array.from({ length: 200 }, (_, k) => event(k, k < 150 ? 900 + k * 0.6 : (k - 150) * 17));

  it('merges markers that fall close together into one with a count', () => {
    const marks = layoutMarks(dense, x, WIDTH, text, measure);
    expect(marks.reduce((n, m) => n + m.events.length, 0)).toBe(200);
    for (let k = 1; k < marks.length; k++)
      expect(marks[k]!.x - marks[k - 1]!.x).toBeGreaterThanOrEqual(CHART.merge / 2);
    expect(marks.some((m) => m.events.length > 1)).toBe(true);
  });

  it('never lets markers or labels overlap in a row, at any width', () => {
    for (const width of [400, 700, 1000, 1600]) {
      const sx = (at: number) => CHART.left + (at / 1000) * (width - CHART.left - CHART.right);
      const placed = boxes(layoutMarks(dense, sx, width, text, measure));
      for (const lane of [0, 1]) {
        const row = placed.filter((b) => b.lane === lane).sort((p, q) => p.l - q.l);
        for (let k = 1; k < row.length; k++) expect(row[k]!.l).toBeGreaterThanOrEqual(row[k - 1]!.r);
        for (const b of row) expect(b.r).toBeLessThanOrEqual(width);
      }
    }
  });

  it('cuts labels to the room they have, or leaves them out', () => {
    expect(fit('Paused vitest', 1000, measure)).toBe('Paused vitest');
    expect(fit('Paused vitest', 50, measure)).toMatch(/…$/);
    expect(fit('Paused vitest', 10, measure)).toBeNull();
  });

  it('pushes threshold labels apart when lines sit close', () => {
    expect(axisLabels([100, 95, 60])).toEqual([107, 95, 60]);
  });
});

describe('MemoryTimeline', () => {
  const status = {
    at: 1_000_000,
    memory: { thresholds: { startAt: 0.45, tightBelow: 0.3, criticalBelow: 0.15 } },
  } as unknown as GovernorStatus;

  it('lists a merged marker’s events on hover', () => {
    const events = [0, 1, 2].map((k) => event(k, 999_000 + k * 10));
    render(
      <MemoryTimeline
        status={status}
        points={[
          { at: 0, free: 0.5 },
          { at: 1_000_000, free: 0.4 },
        ]}
        events={events}
        span={{ title: 'last 15 minutes', since: '15 min ago', ms: 900_000 }}
        text={text}
      />,
    );
    const marker = screen.getByRole('button', { name: /^3 events/ });
    expect(marker.textContent).toContain('3');
    fireEvent.mouseEnter(marker);
    const list = screen.getByRole('tooltip');
    expect(within(list).getAllByText(/^Paused job/)).toHaveLength(3);
    expect(document.body.innerHTML).not.toContain('undefined');
  });
});
