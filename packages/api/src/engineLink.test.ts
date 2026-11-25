import { describe, expect, it, vi } from 'vitest';
import { createEngineLink, reconnectDelayMs, type EngineLinkDeps, type LinkConnection } from './engineLink';

/** A fake world: which engine runs (by pid), and the connections the link opened. */
function world(initialPid: number | null) {
  let running = initialPid;
  const opened: { conn: LinkConnection<string>; drop: () => void; closed: boolean }[] = [];
  const timers: (() => void)[] = [];
  const deps: EngineLinkDeps<string> = {
    open: vi.fn(async (_start: boolean, onDisconnect: () => void) => {
      if (running === null) return null;
      const entry = {
        closed: false,
        drop: onDisconnect,
        conn: { client: `client-${running}`, pid: running, close: async () => void (entry.closed = true) },
      };
      opened.push(entry);
      return entry.conn;
    }),
    probe: vi.fn(async () => running),
    connected: vi.fn(),
    lost: vi.fn(),
    setTimer: vi.fn((fn: () => void) => timers.push(fn)),
    clearTimer: vi.fn(),
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    deps,
    opened,
    setRunning: (pid: number | null) => void (running = pid),
    /** Runs the waiting retry, as its timer would. */
    tick: async () => {
      timers.shift()?.();
      await flush();
    },
    flush,
  };
}

describe('the engine link', () => {
  it('connects once, starting the engine only the first time', async () => {
    const w = world(100);
    const link = createEngineLink(w.deps);
    expect(await link.start()).toBe(true);
    expect(w.deps.open).toHaveBeenCalledWith(true, expect.any(Function));
    expect(w.deps.connected).toHaveBeenCalledWith('client-100');
  });

  it('checks when a call says the engine is gone, without waiting for the stream', async () => {
    const w = world(100);
    const link = createEngineLink(w.deps);
    await link.start();
    // A restart the stream hasn't noticed: a call got a 401.
    w.setRunning(200);
    link.suspect();
    await w.flush();
    await w.flush();
    expect(w.deps.connected).toHaveBeenLastCalledWith('client-200');
    // Retry while connected does nothing; while waiting it tries now and may start the engine.
    expect(await link.start()).toBe(true);
    expect(w.deps.open).toHaveBeenCalledTimes(2);
    w.setRunning(null);
    link.suspect();
    await w.flush();
    await w.flush();
    expect(link.waiting()).toBe(true);
    w.setRunning(300);
    expect(await link.start()).toBe(true);
    expect(w.deps.open).toHaveBeenLastCalledWith(true, expect.any(Function));
    expect(link.waiting()).toBe(false);
  });

  it('stays on the same engine when only its stream blinked', async () => {
    const w = world(100);
    const link = createEngineLink(w.deps);
    await link.start();
    w.opened[0]!.drop();
    await w.flush();
    expect(w.deps.lost).not.toHaveBeenCalled();
    expect(w.opened[0]!.closed).toBe(false);
  });

  it('moves to the new engine when another run took its place', async () => {
    const w = world(100);
    const link = createEngineLink(w.deps);
    await link.start();
    w.setRunning(200);
    w.opened[0]!.drop();
    await w.flush();
    expect(w.deps.lost).toHaveBeenCalledTimes(1);
    expect(w.opened[0]!.closed).toBe(true);
    // A reconnect never starts an engine itself.
    expect(w.deps.open).toHaveBeenLastCalledWith(false, expect.any(Function));
    expect(w.deps.connected).toHaveBeenLastCalledWith('client-200');
  });

  it('waits for an engine when none runs, then connects to the next one', async () => {
    const w = world(100);
    const link = createEngineLink(w.deps);
    await link.start();
    w.setRunning(null);
    w.opened[0]!.drop();
    await w.flush();
    expect(w.deps.lost).toHaveBeenCalledTimes(1);
    expect(link.waiting()).toBe(true);
    await w.tick();
    expect(w.deps.setTimer).toHaveBeenLastCalledWith(expect.any(Function), reconnectDelayMs(1));
    w.setRunning(300);
    await w.tick();
    expect(w.deps.connected).toHaveBeenLastCalledWith('client-300');
    expect(link.waiting()).toBe(false);
  });

  it('ignores the old connection’s stream once it moved on', async () => {
    const w = world(100);
    const link = createEngineLink(w.deps);
    await link.start();
    w.setRunning(200);
    w.opened[0]!.drop();
    await w.flush();
    w.opened[0]!.drop();
    await w.flush();
    expect(w.deps.lost).toHaveBeenCalledTimes(1);
    expect(w.deps.connected).toHaveBeenCalledTimes(2);
  });

  it('does nothing after a stop on purpose (quitting, restarting the engine)', async () => {
    const w = world(100);
    const link = createEngineLink(w.deps);
    await link.start();
    await link.stop();
    expect(w.opened[0]!.closed).toBe(true);
    w.setRunning(200);
    w.opened[0]!.drop();
    await w.flush();
    expect(w.deps.probe).not.toHaveBeenCalled();
    expect(w.deps.connected).toHaveBeenCalledTimes(1);
  });

  it('retries when the first connect finds no engine', async () => {
    const w = world(null);
    const link = createEngineLink(w.deps);
    expect(await link.start()).toBe(false);
    expect(w.deps.setTimer).toHaveBeenCalledWith(expect.any(Function), reconnectDelayMs(0));
    w.setRunning(100);
    await w.tick();
    expect(w.deps.connected).toHaveBeenCalledWith('client-100');
  });

  it('backs off up to 10 s', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(reconnectDelayMs)).toEqual([
      500, 1000, 2000, 4000, 8000, 10_000, 10_000,
    ]);
  });
});
