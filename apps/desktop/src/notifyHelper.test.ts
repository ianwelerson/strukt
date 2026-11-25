import {
  encodeNotifyArg,
  notificationId,
  NOTIFY_FLAG,
  routeFromLaunchInfo,
  routeFromNotificationId,
} from '@strukt/shared';
import { describe, expect, it, vi } from 'vitest';
import { notifyRequestFrom, runNotifyHelper, type NotifyHelperDeps } from './notifyHelper';

function deps(canShow = true) {
  let events: { onPosted(): void; onFailed(): void } | undefined;
  let timer: (() => void) | undefined;
  const d: NotifyHelperDeps = {
    post: vi.fn((_n, _id, e) => {
      events = e;
      return canShow;
    }),
    leave: vi.fn(),
    quit: vi.fn(),
    setTimer: vi.fn((fn) => void (timer = fn)),
  };
  return {
    d,
    posted: () => events?.onPosted(),
    failed: () => events?.onFailed(),
    fire: () => timer?.(),
    id: () => vi.mocked(d.post).mock.calls[0]?.[1],
  };
}

describe('the notification helper (ADR 0018, ADR 0023)', () => {
  it('reads the notification the daemon started it with, and only that flag', () => {
    expect(notifyRequestFrom(['/app/Strukt'])).toBeUndefined();
    expect(notifyRequestFrom(['/app/Strukt', encodeNotifyArg({ title: 'Hi', body: 'there' })])).toEqual({
      title: 'Hi',
      body: 'there',
    });
    // Started to notify, but with words that don't read: shows nothing, never opens a window.
    expect(notifyRequestFrom(['/app/Strukt', `${NOTIFY_FLAG}not-json`])).toBeNull();
    expect(notifyRequestFrom(['/app/Strukt', encodeNotifyArg({ title: '   ' })])).toBeNull();
  });

  it('cuts what it shows to the notifier’s limits', () => {
    const n = notifyRequestFrom([encodeNotifyArg({ title: 'x'.repeat(300), body: 'y'.repeat(900) })])!;
    expect(n.title).toHaveLength(200);
    expect(n.body).toHaveLength(500);
  });

  it('posts with the route in the notification’s identifier, so a later click finds it', () => {
    const h = deps();
    runNotifyHelper({ title: 'Something needs you', route: 'space/spc_1' }, h.d, 1000);
    expect(h.d.post).toHaveBeenCalledWith(
      { title: 'Something needs you', route: 'space/spc_1' },
      expect.stringMatching(/^strukt:space\/spc_1#/),
      expect.any(Object),
    );
    expect(routeFromNotificationId(h.id())).toBe('space/spc_1');
    // A route that doesn't read goes nowhere: the click opens Strukt where it was.
    const b = deps();
    runNotifyHelper({ title: 't', route: 'space/../../x y' }, b.d, 1000);
    expect(routeFromNotificationId(b.id())).toBeUndefined();
  });

  it('ends as soon as macOS has the notification, without taking it back', () => {
    const h = deps();
    runNotifyHelper({ title: 'Something needs you' }, h.d, 1000);
    expect(h.d.leave).not.toHaveBeenCalled();
    h.posted();
    h.fire();
    expect(h.d.leave).toHaveBeenCalledTimes(1);
    expect(h.d.quit).not.toHaveBeenCalled();
  });

  it('quits normally when it can’t post, or macOS never takes it', () => {
    const late = deps();
    runNotifyHelper({ title: 't' }, late.d, 1000);
    expect(late.d.setTimer).toHaveBeenCalledWith(expect.any(Function), 1000);
    late.fire();
    late.posted();
    expect(late.d.quit).toHaveBeenCalledTimes(1);
    expect(late.d.leave).not.toHaveBeenCalled();
    const refused = deps();
    runNotifyHelper({ title: 't' }, refused.d, 1000);
    refused.failed();
    expect(refused.d.quit).toHaveBeenCalledTimes(1);
    const unsupported = deps(false);
    runNotifyHelper({ title: 't' }, unsupported.d);
    expect(unsupported.d.quit).toHaveBeenCalledTimes(1);
    const unread = deps();
    runNotifyHelper(null, unread.d);
    expect(unread.d.post).not.toHaveBeenCalled();
    expect(unread.d.quit).toHaveBeenCalledTimes(1);
  });
});

describe('routes in notification identifiers', () => {
  it('carries a route that reads, and only that', () => {
    expect(notificationId('space/spc_1', 'abc')).toBe('strukt:space/spc_1#abc');
    expect(notificationId(undefined, 'abc')).toBe('strukt:#abc');
    expect(routeFromNotificationId(notificationId('activity'))).toBe('activity');
    expect(routeFromNotificationId(notificationId(undefined))).toBeUndefined();
    for (const bad of ['', 'space/a b', 'space/../x', '$(rm -rf ~)', 'a'.repeat(300), 'space/x/y'])
      expect(routeFromNotificationId(notificationId(bad))).toBeUndefined();
    // Identifiers made by hand or by something else carry nothing.
    for (const id of ['space/spc_1', 'strukt:space/a;b#x', 'strukt:inbox', 'strukt:inbox#a b', 42, null])
      expect(routeFromNotificationId(id)).toBeUndefined();
  });

  it('makes each identifier unique, so one notification never replaces another', () => {
    expect(notificationId('inbox')).not.toBe(notificationId('inbox'));
  });

  it('reads the route of the click that started the app', () => {
    const info = {
      actionIdentifier: 'com.apple.UNNotificationDefaultActionIdentifier',
      date: 1,
      identifier: 'strukt:inbox#a1',
      userInfo: {},
    };
    expect(routeFromLaunchInfo(info)).toBe('inbox');
    // A normal start: Electron passes an empty object.
    expect(routeFromLaunchInfo({})).toBeUndefined();
    expect(routeFromLaunchInfo(undefined)).toBeUndefined();
    expect(routeFromLaunchInfo({ identifier: 'not-ours' })).toBeUndefined();
  });
});
