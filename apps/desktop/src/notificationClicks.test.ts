import { notificationId } from '@strukt/shared';
import { describe, expect, it, vi } from 'vitest';
import { createNotificationClicks, type ClickableNote } from './notificationClicks';

/** A stand-in for Electron's Notification: records its listeners and can be clicked. */
function fakeNote(id: string) {
  const listeners: Record<string, ((e?: unknown, index?: number) => void)[]> = {};
  const note: ClickableNote & { click(): void; close(): void; press(index: number): void; shown: boolean } = {
    id,
    shown: false,
    on(event: string, listener: (e?: unknown, index?: number) => void) {
      (listeners[event] ??= []).push(listener);
      return note;
    },
    show() {
      note.shown = true;
    },
    click: () => listeners.click?.forEach((l) => l()),
    close: () => listeners.close?.forEach((l) => l()),
    press: (index: number) => listeners.action?.forEach((l) => l(undefined, index)),
  } as ClickableNote & { click(): void; close(): void; press(index: number): void; shown: boolean };
  return note;
}

function setup(delivered: ReturnType<typeof fakeNote>[] = [], limit?: number) {
  const created: ReturnType<typeof fakeNote>[] = [];
  const open = vi.fn();
  const clicks = createNotificationClicks(
    {
      create: ({ id }) => {
        const n = fakeNote(id);
        created.push(n);
        return n;
      },
      delivered: vi.fn(async () => delivered),
      open,
    },
    limit,
  );
  return { clicks, created, open };
}

describe('notification clicks (ADR 0023)', () => {
  it('opens the screen of a notification the app showed', () => {
    const { clicks, created, open } = setup();
    const id = clicks.show({ title: 'Review ready', route: 'review/pr_1' });
    expect(id).toMatch(/^strukt:review\/pr_1#/);
    expect(created[0]!.shown).toBe(true);
    created[0]!.click();
    expect(open).toHaveBeenCalledWith('review/pr_1');
    // Clicked notifications leave Notification Center; the app lets go of them.
    expect(clicks.held()).toBe(0);
  });

  it('opens the app where it was for a notification without a route', () => {
    const { clicks, created, open } = setup();
    clicks.show({ title: 'Done' });
    created[0]!.click();
    expect(open).toHaveBeenCalledWith(undefined);
  });

  it('picks up notifications left by the helper or an earlier run, once each', async () => {
    const fromHelper = fakeNote(notificationId('space/spc_9'));
    const older = fakeNote('a-random-uuid');
    const { clicks, open } = setup([fromHelper, older]);
    expect(await clicks.adopt()).toBe(2);
    // Reading again (the engine connected again) adds nothing twice.
    expect(await clicks.adopt()).toBe(0);
    fromHelper.click();
    expect(open).toHaveBeenLastCalledWith('space/spc_9');
    // One from before routes were carried still brings Strukt forward.
    older.click();
    expect(open).toHaveBeenLastCalledWith(undefined);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('reads again when asked while a read runs, so nothing posted meanwhile is missed', async () => {
    const delivered: ReturnType<typeof fakeNote>[] = [];
    const { clicks } = setup(delivered);
    const first = clicks.adopt();
    delivered.push(fakeNote(notificationId('inbox')));
    const second = clicks.adopt();
    expect(await first).toBe(1);
    expect(await second).toBe(0);
    expect(clicks.held()).toBe(1);
  });

  it('keeps going when Notification Center can’t be read', async () => {
    const clicks = createNotificationClicks({
      create: ({ id }) => fakeNote(id),
      delivered: () => Promise.reject(new Error('unsigned build')),
      open: vi.fn(),
    });
    expect(await clicks.adopt()).toBe(0);
  });

  it('lets go of closed notifications and holds at most a limit', () => {
    const { clicks, created } = setup([], 3);
    for (let i = 0; i < 5; i++) clicks.show({ title: `n${i}` });
    expect(clicks.held()).toBe(3);
    created[4]!.close();
    expect(clicks.held()).toBe(2);
  });
});

describe('a meeting alert', () => {
  it('runs Join or Prep from its buttons, and a body click still opens its route', () => {
    const { clicks, created, open } = setup();
    const joined = vi.fn();
    const prepped = vi.fn();
    clicks.show({
      title: 'A meeting starts in 3 min',
      route: 'meeting/0123456789abcdef',
      actions: [
        { label: 'Join', run: joined },
        { label: 'Prep', run: prepped },
      ],
    });
    created[0]!.press(0);
    expect(joined).toHaveBeenCalledTimes(1);
    created[0]!.press(1);
    expect(prepped).toHaveBeenCalledTimes(1);
    created[0]!.click();
    expect(open).toHaveBeenCalledWith('meeting/0123456789abcdef');
  });
});
