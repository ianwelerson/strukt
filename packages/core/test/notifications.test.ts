import { openDatabase } from '@strukt/db';
import { ProviderRegistry, type Notification } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import { createNotificationClients, createNotifier, inboxNotification } from '../src/notifications';
import { createSettings } from '../src/settings';

function setup() {
  const database = openDatabase({ file: ':memory:' });
  const settings = createSettings(database);
  const providers = new ProviderRegistry();
  const delivered: Notification[] = [];
  providers.register(
    { id: 'test', kind: 'notifications', displayName: 'Test' } as never,
    { id: 'test', displayName: 'Test', notify: async (n: Notification) => void delivered.push(n) } as never,
  );
  const notifier = createNotifier({ database, settings, providers });
  return { database, settings, notifier, delivered };
}

describe('notifications', () => {
  it('records each one for the app and hands it to every notifications provider', async () => {
    const { database, notifier, delivered } = setup();
    expect(await notifier.send({ title: '#12 Looks good', body: 'Fix the login', route: 'reviews' })).toBe(
      true,
    );
    expect(database.events.list({ types: ['notification.sent'] }).map((e) => e.data)).toEqual([
      { title: '#12 Looks good', body: 'Fix the login', route: 'reviews', appShows: false },
    ]);
    expect(delivered).toHaveLength(1);
  });

  it('says whether an app was connected to show it, so a late reader never shows it twice', async () => {
    const database = openDatabase({ file: ':memory:' });
    const clients = createNotificationClients();
    const notifier = createNotifier({
      database,
      settings: createSettings(database),
      providers: new ProviderRegistry(),
      clients,
    });
    await notifier.send({ title: 'While closed' });
    const release = clients.add();
    await notifier.send({ title: 'While open' });
    release();
    expect(database.events.list({ types: ['notification.sent'] }).map((e) => e.data)).toEqual([
      { title: 'While closed', appShows: false },
      { title: 'While open', appShows: true },
    ]);
  });

  it('sends none while notifications.enabled is off', async () => {
    const { database, settings, notifier, delivered } = setup();
    settings.set({ key: 'notifications.enabled', value: false });
    expect(await notifier.send({ title: 'Something needs you' })).toBe(false);
    expect(database.events.list({ types: ['notification.sent'] })).toEqual([]);
    expect(delivered).toEqual([]);
  });

  it('words a batch of cards as one notification', () => {
    expect(inboxNotification(1, ['Fix login'])).toEqual({
      title: 'Something needs you',
      body: 'Fix login',
      route: 'inbox',
    });
    expect(inboxNotification(5, ['a', 'b', '', 'c', 'd']).body).toBe('a, b, c, …');
  });

  it('counts clients that show notifications, each released once', () => {
    const clients = createNotificationClients();
    const a = clients.add();
    const b = clients.add();
    expect(clients.count()).toBe(2);
    a();
    a();
    expect(clients.count()).toBe(1);
    b();
    expect(clients.count()).toBe(0);
  });
});
