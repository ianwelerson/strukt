import { describe, expect, it, vi } from 'vitest';
import {
  abortable,
  callSignal,
  CallInterruptedError,
  CallStoppedError,
  CallTimeoutError,
  createInterrupts,
  deadline,
  isInterrupted,
  watchClock,
  withCallSignal,
} from './interrupt';

const never = () => new Promise<never>(() => {});

describe('deadline', () => {
  it('gives the answer when it comes in time', async () => {
    await expect(deadline(async () => 7, { timeoutMs: 1000 })).resolves.toBe(7);
  });

  it('stops waiting after the timeout, and aborts the call', async () => {
    let seen: AbortSignal | undefined;
    const p = deadline(
      (signal) => {
        seen = signal;
        return never();
      },
      { timeoutMs: 20, timeoutMessage: 'Mail didn’t answer in 0 s.' },
    );
    await expect(p).rejects.toBeInstanceOf(CallTimeoutError);
    await expect(p).rejects.toThrow('Mail didn’t answer');
    expect(seen?.aborted).toBe(true);
  });

  it('ends at once when the Mac sleeps', async () => {
    const hub = createInterrupts();
    const p = deadline(() => never(), { timeoutMs: 60_000, signals: [hub.signal()] });
    hub.interrupt('sleep');
    const error = await p.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CallInterruptedError);
    expect(isInterrupted(error)).toBe(true);
    expect((error as CallInterruptedError).reason).toBe('sleep');
  });

  it('refuses at once when a signal already aborted', async () => {
    const c = new AbortController();
    c.abort();
    const run = vi.fn(async () => 1);
    await expect(deadline(run, { timeoutMs: 1000, signals: [c.signal] })).rejects.toBeInstanceOf(
      CallStoppedError,
    );
    expect(run).not.toHaveBeenCalled();
  });
});

describe('interrupts', () => {
  it('gives a new signal after each interruption and says when it is back', async () => {
    const hub = createInterrupts();
    const first = hub.signal();
    expect(await hub.whenBack(10)).toBe(true);
    hub.interrupt('offline');
    expect(first.aborted).toBe(true);
    expect(hub.signal().aborted).toBe(false);
    expect(hub.down()).toBe(true);
    const waiting = hub.whenBack(5000);
    hub.back();
    expect(await waiting).toBe(true);
    expect(hub.down()).toBe(false);
  });

  it('gives up waiting after the timeout', async () => {
    const hub = createInterrupts();
    hub.interrupt('sleep');
    expect(await hub.whenBack(10)).toBe(false);
  });

  it('tells listeners', () => {
    const hub = createInterrupts({ now: () => 5 });
    const heard: string[] = [];
    hub.onInterrupt((r, at) => heard.push(`${r}@${at}`));
    hub.onBack((at) => heard.push(`back@${at}`));
    hub.interrupt('sleep');
    hub.back();
    hub.back();
    expect(heard).toEqual(['sleep@5', 'back@5']);
  });
});

describe('call signal', () => {
  it('reaches calls made inside, across awaits', async () => {
    const c = new AbortController();
    const seen = await withCallSignal(c.signal, async () => {
      await new Promise((r) => setTimeout(r, 1));
      return callSignal();
    });
    expect(seen).toBe(c.signal);
    expect(callSignal()).toBeUndefined();
  });

  it('abortable rejects when the signal aborts', async () => {
    const c = new AbortController();
    const p = abortable(never(), c.signal);
    c.abort(new CallStoppedError('You stopped it.'));
    await expect(p).rejects.toThrow('You stopped it.');
  });
});

describe('watchClock', () => {
  it('spots a jump of the wall clock as a sleep', () => {
    let t = 1_000_000;
    const gaps: number[] = [];
    const w = watchClock({ now: () => t, tickMs: 5000, gapMs: 20_000, onGap: (g) => gaps.push(g.gapMs) });
    t += 5000;
    expect(w.check()).toBeNull();
    t += 6000;
    expect(w.check()).toBeNull();
    t += 245_000;
    expect(w.check()).toMatchObject({ gapMs: 240_000 });
    expect(gaps).toEqual([240_000]);
    w.stop();
  });
});
