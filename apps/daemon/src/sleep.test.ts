import { createInterrupts } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import { startSleepWatch } from './sleep';

function setup(online = true) {
  const interrupts = createInterrupts();
  const sleeps: { from: number; to: number }[] = [];
  const heard: string[] = [];
  interrupts.onInterrupt((r) => heard.push(r));
  interrupts.onBack(() => heard.push('back'));
  let checks = 0;
  const watch = startSleepWatch({
    interrupts,
    checkOnline: async () => {
      checks++;
      return online;
    },
    onSleep: (s) => sleeps.push(s),
    watch: false,
  });
  return { interrupts, sleeps, heard, watch, checks: () => checks };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('sleep and wake', () => {
  it("the app's suspend stops calls before the sleep; resume marks it and checks the connection", async () => {
    const s = setup();
    const signal = s.interrupts.signal();
    s.watch.power('suspend', 1000);
    expect(signal.aborted).toBe(true);
    expect(s.watch.asleep()).toBe(true);
    s.watch.power('resume', 241_000);
    await flush();
    expect(s.sleeps).toEqual([{ from: 1000, to: 241_000 }]);
    expect(s.checks()).toBe(1);
    expect(s.heard).toEqual(['sleep', 'sleep', 'back']);
    expect(s.interrupts.down()).toBe(false);
    // The clock watch sees the same sleep after the app said so: not counted twice.
    s.watch.clockGap({ from: 1000, to: 245_000, gapMs: 239_000 });
    expect(s.sleeps).toHaveLength(1);
  });

  it('with no window open, a jump of the clock marks the sleep', async () => {
    const s = setup();
    s.watch.clockGap({ from: 10_000, to: 250_000, gapMs: 235_000 });
    await flush();
    expect(s.sleeps).toEqual([{ from: 10_000, to: 250_000 }]);
    expect(s.heard).toEqual(['sleep', 'back']);
  });

  it('stays down while the connection is not back', async () => {
    const s = setup(false);
    s.watch.clockGap({ from: 0, to: 100_000, gapMs: 95_000 });
    await flush();
    expect(s.interrupts.down()).toBe(true);
    expect(s.heard).toEqual(['sleep']);
  });
});
