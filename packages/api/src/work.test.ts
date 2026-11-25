import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeTracker } from '@strukt/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let daemon: TestDaemon | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

describe('Work over the API', () => {
  it('connects a tracker, refreshes, shows the board and queues an item', async () => {
    const secrets = memorySecretStore();
    const tracker = createFakeTracker({
      id: 'linear',
      displayName: 'Linear',
      items: [{ key: 'HBR-1', title: 'First', status: 'st-todo', description: 'Do it.' }],
    });
    daemon = await startTestDaemon({
      providers: new ProviderRegistry().register(
        {
          kind: 'tracker',
          id: 'linear',
          displayName: 'Linear',
          auth: 'api_key',
          secret: 'linear.apiKey',
          tested: true,
        },
        tracker,
      ),
      secrets,
    });
    const { api } = daemon.client();
    expect((await api.integrations.list.query()).map((i) => [i.id, i.state])).toEqual([
      ['linear', 'not_connected'],
    ]);
    const connected = await api.integrations.connect.mutate({
      providerId: 'linear',
      secret: 'lin_api_secret1',
    });
    expect(JSON.stringify(connected)).not.toContain('lin_api_secret1');
    expect(await secrets.get('linear.apiKey')).toBe('lin_api_secret1');
    expect(await api.work.refresh.mutate({})).toEqual([{ provider: 'linear', ok: true, count: 1 }]);
    const board = await api.work.board.query({});
    expect(board.cards.map((c) => [c.key, c.column])).toEqual([['HBR-1', 'todo']]);
    expect(board.sources[0]).toMatchObject({ provider: 'linear', error: null });
    const detail = await api.work.item.query({ workItemId: 'linear:HBR-1' });
    expect(detail).toMatchObject({ description: 'Do it.', updatedAt: 0 });
    // No project yet: queuing asks for one.
    await expect(api.queue.addItem.mutate({ workItemId: 'linear:HBR-1' })).rejects.toThrow(
      /Pick the project/,
    );
    expect(await api.queue.next.query()).toEqual({ itemId: null, heldBy: null, stackOn: null });
    await api.features.set.mutate({ id: 'work', on: false });
    expect((await api.settings.get.query({}))['features.work']).toBe(false);
    await api.integrations.disconnect.mutate({ providerId: 'linear' });
    expect(await secrets.get('linear.apiKey')).toBeUndefined();
    expect((await api.work.board.query({})).cards).toEqual([]);
  });
});
