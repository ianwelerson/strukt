import { afterEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let daemon: TestDaemon | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

describe('Travel mode over the API', () => {
  it('reports offline and low-bandwidth, and only you switch the mode or send the Outbox', async () => {
    const net = { up: true };
    daemon = await startTestDaemon({ connectivityProbe: async () => net.up });
    const { api } = daemon.client();

    let status = await api.travel.status.query();
    expect(status).toMatchObject({ mode: 'normal', offline: false, outbox: 0, limits: [], held: [] });

    net.up = false;
    status = await api.travel.check.mutate();
    expect(status).toMatchObject({ mode: 'offline', offline: true });

    // Low-bandwidth needs Travel mode, and the plain settings call can't switch it.
    await expect(api.travel.setLowBandwidth.mutate({ on: true })).rejects.toThrow(/Turn on Travel mode/);
    await expect(
      api.settings.set.mutate({ key: 'travel.lowBandwidth', value: true, scope: { scope: 'global' } }),
    ).rejects.toThrow(/Only you switch low-bandwidth mode/);
    await api.features.set.mutate({ id: 'travel', on: true });
    net.up = true;
    await api.travel.check.mutate();
    await api.travel.check.mutate();
    expect(await api.travel.setLowBandwidth.mutate({ on: true })).toEqual({ mode: 'low_bandwidth' });
    expect((await api.travel.status.query()).lowBandwidth).toBe(true);
    await api.travel.setSetting.mutate({ key: 'memory.keepAwakeThroughLimit', value: true });
    expect((await api.settings.get.query({}))['memory.keepAwakeThroughLimit']).toBe(true);

    expect(await api.outbox.list.query({})).toEqual([]);
    expect(await api.limits.list.query()).toEqual([]);
    expect(await api.travel.lastPrepare.query()).toBeNull();
    expect((await api.travel.prepare.mutate()).spaces).toEqual([]);
  });

  it("the window's check answers at once while the probe still waits", async () => {
    let answer: (up: boolean) => void = () => {};
    daemon = await startTestDaemon({
      connectivityProbe: () => new Promise<boolean>((resolve) => (answer = resolve)),
    });
    const { api } = daemon.client();
    const started = Date.now();
    const status = await api.travel.check.mutate({ wait: false });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(status.offline).toBe(false);
    answer(false);
    await new Promise((r) => setTimeout(r, 20));
    expect((await api.travel.status.query()).offline).toBe(true);
  });

  it('keeps the actions Home may not take to you', () => {
    const tiers = Object.fromEntries(listProcedures().map((p) => [p.path, p.meta?.tier]));
    expect(tiers['travel.setLowBandwidth']).toBe('never');
    expect(tiers['outbox.send']).toBe('never');
    expect(tiers['outbox.discard']).toBe('never');
    expect(tiers['travel.status']).toBe('read');
  });
});
