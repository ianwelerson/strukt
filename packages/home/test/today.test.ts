import { describe, expect, it } from 'vitest';
import { startOfDay, stretchesOf } from '../src/today';

const H = 3_600_000;
const day = startOfDay(new Date(2026, 10, 19, 15, 0).getTime());
const at = (h: number) => day + h * H;
const status = (h: number, from: string, to: string) => ({
  type: 'space.status_changed',
  at: at(h),
  data: { from, to },
});

describe('spaces today', () => {
  it('turns status changes into stretches of the day', () => {
    const events = [
      status(9, 'ready', 'working'),
      status(11, 'working', 'waiting'),
      status(12, 'waiting', 'in_review'),
    ];
    expect(stretchesOf(events, 'ready', day, at(15))).toEqual([
      { kind: 'ask', from: day, to: at(9) },
      { kind: 'run', from: at(9), to: at(11) },
      { kind: 'ask', from: at(11), to: at(12) },
      { kind: 'rev', from: at(12), to: at(15) },
    ]);
  });

  it('lays a memory pause over what the status says, then picks it up again', () => {
    const events = [
      status(9, 'ready', 'working'),
      { type: 'governor.froze', at: at(10), data: {} },
      { type: 'governor.resumed', at: at(11), data: {} },
    ];
    expect(stretchesOf(events, 'ready', at(9), at(12))).toEqual([
      { kind: 'run', from: at(9), to: at(10) },
      { kind: 'pause', from: at(10), to: at(11) },
      { kind: 'run', from: at(11), to: at(12) },
    ]);
  });

  it('leaves a gap while setting up, and joins stretches of the same kind', () => {
    const events = [
      status(9, 'new', 'setting_up'),
      status(10, 'setting_up', 'ready'),
      status(11, 'ready', 'waiting'),
    ];
    expect(stretchesOf(events, 'new', at(9), at(12))).toEqual([{ kind: 'ask', from: at(10), to: at(12) }]);
  });

  it('keeps a quiet space in its status all day', () => {
    expect(stretchesOf([], 'in_review', day, at(15))).toEqual([{ kind: 'rev', from: day, to: at(15) }]);
    expect(stretchesOf([], 'done', day, at(15))).toEqual([]);
  });
});
