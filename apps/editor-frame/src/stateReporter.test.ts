import { describe, expect, it } from 'vitest';
import { stateReporter } from './stateReporter';

/** A hand-driven clock: frames and timers run only when the test says so. */
function manual() {
  const frames: (() => void)[] = [];
  const timers = new Map<number, { f: () => void; ms: number }>();
  let id = 0;
  return {
    schedule: {
      frame: (f: () => void) => void frames.push(f),
      later: (f: () => void, ms: number) => {
        timers.set(++id, { f, ms });
        return id;
      },
      cancel: (t: unknown) => void timers.delete(t as number),
    },
    paint() {
      for (const f of frames.splice(0)) f();
    },
    elapse() {
      const due = [...timers.values()];
      timers.clear();
      for (const t of due) t.f();
    },
    pendingTimers: () => timers.size,
  };
}

describe('stateReporter', () => {
  it('sends a new side view at the next frame, without waiting', () => {
    const clock = manual();
    const sent: unknown[] = [];
    let state = { view: 'workbench.view.explorer' as string | null, line: 1 };
    const send = stateReporter(
      () => state,
      (m) => sent.push(m),
      clock.schedule,
      100,
    );
    send();
    clock.paint();
    expect(sent).toEqual([{ view: 'workbench.view.explorer', line: 1 }]);
    state = { view: null, line: 1 };
    send();
    clock.paint();
    expect(sent).toHaveLength(2);
  });

  it('waits for quiet before sending cursor moves, and sends the latest only', () => {
    const clock = manual();
    const sent: { line: number }[] = [];
    let state = { view: null as string | null, line: 1 };
    const send = stateReporter(
      () => state,
      (m) => sent.push(m),
      clock.schedule,
      100,
    );
    send();
    clock.paint();
    sent.length = 0;
    for (let line = 2; line <= 20; line++) {
      state = { view: null, line };
      send();
      send();
      clock.paint();
    }
    // One timer at most, restarted by every change.
    expect(clock.pendingTimers()).toBe(1);
    expect(sent).toEqual([]);
    clock.elapse();
    expect(sent).toEqual([{ view: null, line: 20 }]);
  });

  it('never repeats a message', () => {
    const clock = manual();
    const sent: unknown[] = [];
    const state = { view: 'workbench.view.search', line: 3 };
    const send = stateReporter(
      () => state,
      (m) => sent.push(m),
      clock.schedule,
      100,
    );
    send();
    clock.paint();
    send();
    clock.paint();
    clock.elapse();
    expect(sent).toHaveLength(1);
  });
});
