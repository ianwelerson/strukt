import { describe, expect, it } from 'vitest';
import {
  CHECK_EVERY_MS,
  createUpdater,
  downloadedVersion,
  FIRST_CHECK_MS,
  feedUrl,
  newerRelease,
  parseFeed,
  updateChannel,
  updateMode,
  type AutoUpdaterLike,
  type RequirementInput,
  type SelfInstallerLike,
} from './updates';

const HOST = 'https://downloads.strukt.app';
const signed: RequirementInput = {
  packaged: true,
  signed: true,
  updateUrl: HOST,
  preview: false,
  platform: 'darwin',
  arch: 'arm64',
  version: '0.5.0',
  appPath: '/Applications/Strukt.app/Contents/Resources/app.asar',
  env: {},
};

describe('update gating', () => {
  it('hands a signed, packaged Mac build with a feed to Squirrel.Mac', () => {
    expect(updateMode(signed)).toEqual({
      on: true,
      mode: 'squirrel',
      channel: 'stable',
      origin: HOST,
      feedUrl: `${HOST}/updates/stable/darwin-arm64/releases.json`,
      downloadUrl: `${HOST}/latest?mac=arm64&channel=stable`,
    });
  });

  it('updates an unsigned test build itself, from the same feed', () => {
    expect(updateMode({ ...signed, signed: false, version: '0.9.0-alpha.7' })).toEqual({
      on: true,
      mode: 'self',
      channel: 'alpha',
      origin: HOST,
      feedUrl: `${HOST}/updates/alpha/darwin-arm64/releases.json`,
      downloadUrl: `${HOST}/latest?mac=arm64&channel=alpha`,
    });
  });

  it('keeps an unsigned build on when translocated: it offers the download instead', () => {
    const appPath = '/private/var/folders/x/AppTranslocation/y/d/Strukt.app/z';
    expect(updateMode({ ...signed, signed: false, appPath })).toMatchObject({ on: true, mode: 'self' });
    expect(updateMode({ ...signed, appPath })).toEqual({ on: false, reason: 'translocated' });
  });

  it('is off in development and dev preview builds, signed or not', () => {
    for (const s of [true, false]) {
      expect(updateMode({ ...signed, signed: s, packaged: false })).toEqual({
        on: false,
        reason: 'development',
      });
      expect(updateMode({ ...signed, signed: s, preview: true })).toEqual({ on: false, reason: 'preview' });
      expect(updateMode({ ...signed, signed: s, updateUrl: null })).toEqual({ on: false, reason: 'no-feed' });
    }
  });

  it('takes a local feed only in an unsigned build packaged for it', () => {
    const local = 'http://127.0.0.1:8123';
    expect(updateMode({ ...signed, signed: false, updateUrl: local })).toMatchObject({ reason: 'no-feed' });
    expect(updateMode({ ...signed, updateUrl: local, testFeed: true })).toMatchObject({ reason: 'no-feed' });
    expect(updateMode({ ...signed, signed: false, updateUrl: local, testFeed: true })).toMatchObject({
      on: true,
      mode: 'self',
      origin: local,
      feedUrl: `${local}/updates/stable/darwin-arm64/releases.json`,
    });
    for (const other of ['http://localhost:8123', 'http://127.0.0.2:1', 'http://10.0.0.1:80'])
      expect(updateMode({ ...signed, signed: false, updateUrl: other, testFeed: true })).toMatchObject({
        reason: 'no-feed',
      });
  });

  it('says why it is off otherwise', () => {
    expect(updateMode({ ...signed, packaged: false, signed: false })).toEqual({
      on: false,
      reason: 'development',
    });
    expect(updateMode({ ...signed, preview: true })).toMatchObject({ reason: 'preview' });
    expect(updateMode({ ...signed, updateUrl: null })).toMatchObject({ reason: 'no-feed' });
    expect(updateMode({ ...signed, updateUrl: 'http://downloads.strukt.app' })).toMatchObject({
      reason: 'no-feed',
    });
    expect(updateMode({ ...signed, env: { STRUKT_UPDATES: 'off' } })).toMatchObject({ reason: 'turned-off' });
    // Demo mode reaches no real service, so it never reads the feed.
    expect(updateMode({ ...signed, env: { STRUKT_DEMO: '1' } })).toMatchObject({ reason: 'demo' });
    expect(
      updateMode({ ...signed, appPath: '/private/var/folders/x/AppTranslocation/y/d/Strukt.app/z' }),
    ).toMatchObject({ reason: 'translocated' });
    expect(updateMode({ ...signed, platform: 'linux' })).toMatchObject({ on: false });
  });

  it('builds the feed address for this Mac and channel', () => {
    expect(feedUrl(HOST, 'alpha', 'x64')).toBe(`${HOST}/updates/alpha/darwin-x64/releases.json`);
    expect(updateMode({ ...signed, arch: 'x64', version: '0.9.0-alpha.7' })).toMatchObject({
      channel: 'alpha',
      feedUrl: `${HOST}/updates/alpha/darwin-x64/releases.json`,
    });
  });
});

describe('the channel', () => {
  it('follows the version: prereleases on alpha, releases on stable', () => {
    expect(updateChannel('0.9.0-alpha.7', {})).toBe('alpha');
    expect(updateChannel('1.0.0-rc.1', {})).toBe('alpha');
    expect(updateChannel('1.0.0', {})).toBe('stable');
  });

  it('puts an alpha build on the alpha feed by default, where prereleases are listed', () => {
    for (const version of ['0.9.0-alpha.7', '0.9.0-alpha.8'])
      expect(updateMode({ ...signed, version })).toMatchObject({
        on: true,
        channel: 'alpha',
        feedUrl: `${HOST}/updates/alpha/darwin-arm64/releases.json`,
      });
  });

  it('can be chosen with STRUKT_UPDATE_CHANNEL', () => {
    expect(updateChannel('1.0.0', { STRUKT_UPDATE_CHANNEL: 'alpha' })).toBe('alpha');
    expect(updateChannel('0.9.0-alpha.7', { STRUKT_UPDATE_CHANNEL: 'stable' })).toBe('stable');
    expect(updateChannel('1.0.0', { STRUKT_UPDATE_CHANNEL: 'nightly' })).toBe('stable');
  });
});

const SHA = 'ab'.repeat(32);
const feed = (version: string, extra: Record<string, unknown> = {}) => ({
  currentRelease: version,
  releases: [
    {
      version,
      updateTo: {
        version,
        name: version,
        notes: 'n',
        pub_date: '2026-11-07T00:00:00Z',
        url: `${HOST}/releases/${version}/Strukt-darwin-arm64-${version}.zip`,
        ...extra,
      },
    },
  ],
});

describe('the feed', () => {
  it('reads the newest release and its ZIP', () => {
    expect(parseFeed(feed('0.9.0-alpha.7'))).toEqual({
      current: {
        version: '0.9.0-alpha.7',
        url: `${HOST}/releases/0.9.0-alpha.7/Strukt-darwin-arm64-0.9.0-alpha.7.zip`,
        notes: 'n',
      },
    });
    expect(parseFeed({ currentRelease: '', releases: [] })).toEqual({ current: null });
  });

  it("reads the ZIP's SHA-256 and size when the feed has them", () => {
    expect(parseFeed(feed('1.0.0', { sha256: SHA.toUpperCase(), size: 42 }))?.current).toMatchObject({
      sha256: SHA,
      size: 42,
    });
    const bad = parseFeed(feed('1.0.0', { sha256: 'abc', size: -1 }))!.current!;
    expect(bad).not.toHaveProperty('sha256');
    expect(bad).not.toHaveProperty('size');
  });

  it("takes a ZIP only from the feed's own site when an origin is given", () => {
    expect(parseFeed(feed('1.0.0'), HOST)?.current?.version).toBe('1.0.0');
    expect(parseFeed(feed('1.0.0'), 'https://other.example')).toBeNull();
    const elsewhere = feed('1.0.0');
    elsewhere.releases[0]!.updateTo.url = 'https://downloads.strukt.app.evil.example/x.zip';
    expect(parseFeed(elsewhere, HOST)).toBeNull();
  });

  it('refuses anything that is not a feed', () => {
    expect(parseFeed(null)).toBeNull();
    expect(parseFeed('x')).toBeNull();
    expect(parseFeed({ releases: [] })).toBeNull();
    expect(parseFeed({ currentRelease: '1.0.0', releases: [] })).toBeNull();
    const insecure = feed('1.0.0');
    insecure.releases[0]!.updateTo.url = 'http://x/y.zip';
    expect(parseFeed(insecure)).toBeNull();
  });

  it('offers only a newer version, never an older one', () => {
    const f = parseFeed(feed('0.9.0-alpha.7'))!;
    expect(newerRelease(f, '0.9.0-alpha.6')?.version).toBe('0.9.0-alpha.7');
    expect(newerRelease(f, '0.9.0-alpha.7')).toBeNull();
    expect(newerRelease(f, '0.9.0-alpha.10')).toBeNull();
    expect(newerRelease(f, '0.9.0')).toBeNull();
    expect(newerRelease({ current: null }, '0.1.0')).toBeNull();
    // A release is newer than its own prereleases, so an alpha tester moves on to it.
    expect(newerRelease(parseFeed(feed('0.9.0'))!, '0.9.0-alpha.7')?.version).toBe('0.9.0');
  });
});

/** Electron's autoUpdater, scripted. */
function fakeUpdater() {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const calls = { feed: '', serverType: '', checks: 0, installs: 0 };
  const updater: AutoUpdaterLike = {
    setFeedURL: ({ url, serverType }) => void ((calls.feed = url), (calls.serverType = serverType ?? '')),
    checkForUpdates: () => void calls.checks++,
    quitAndInstall: () => void calls.installs++,
    on: (event: string, l: (...args: never[]) => void) =>
      handlers.set(event, l as (...args: unknown[]) => void),
  };
  const emit = (event: string, ...args: unknown[]) => handlers.get(event)?.(...args);
  return { updater, calls, emit };
}

const FEED = `${HOST}/updates/stable/darwin-arm64/releases.json`;
const ON = {
  on: true,
  mode: 'squirrel',
  channel: 'stable',
  feedUrl: FEED,
  origin: HOST,
  downloadUrl: `${HOST}/latest?mac=arm64&channel=stable`,
} as const;
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the updater', () => {
  it('never touches the autoUpdater or the feed when updates are off', async () => {
    let made = 0;
    let fetched = 0;
    const u = createUpdater({
      updates: { on: false, reason: 'test-build' },
      current: '0.5.0',
      autoUpdater: () => {
        made++;
        return fakeUpdater().updater;
      },
      fetchFeed: async () => void fetched++,
    });
    u.start();
    expect(u.status()).toEqual({ state: 'off', reason: 'test-build', current: '0.5.0' });
    expect(u.check().state).toBe('off');
    expect(await u.install()).toBe(false);
    expect(u.downloadPage()).toBeNull();
    expect(made).toBe(0);
    expect(fetched).toBe(0);
  });

  it('checks on a timer, downloads a newer version and installs only when asked', async () => {
    const f = fakeUpdater();
    let scheduled: { fn: () => void; ms: number; every: number } | undefined;
    const downloaded: [string, string][] = [];
    let served = feed('0.5.0');
    const fetched: string[] = [];
    const u = createUpdater({
      updates: ON,
      current: '0.5.0',
      autoUpdater: () => f.updater,
      onDownloaded: (v, n) => void downloaded.push([v, n]),
      fetchFeed: async (url) => (fetched.push(url), served),
      now: () => 1000,
      schedule: (fn, ms, every) => {
        scheduled = { fn, ms, every };
        return () => {};
      },
    });
    u.start();
    expect(f.calls).toMatchObject({ feed: FEED, serverType: 'json' });
    expect(scheduled).toMatchObject({ ms: FIRST_CHECK_MS, every: CHECK_EVERY_MS });
    expect(u.status()).toMatchObject({ state: 'idle', current: '0.5.0' });
    expect(u.status()).not.toHaveProperty('unsigned');
    expect(await u.install()).toBe(false);

    // The same version: up to date without asking Squirrel.Mac.
    scheduled!.fn();
    expect(u.status().state).toBe('checking');
    // A second check while one runs is a no-op.
    u.check();
    await flush();
    expect(fetched).toEqual([FEED]);
    expect(f.calls.checks).toBe(0);
    expect(u.status()).toMatchObject({ state: 'up-to-date', checkedAt: 1000 });

    // A newer one goes on to Squirrel.Mac, which downloads it.
    served = feed('0.6.0');
    u.check();
    await flush();
    expect(f.calls.checks).toBe(1);
    f.emit('update-available');
    expect(u.status().state).toBe('downloading');
    f.emit('update-downloaded', {}, 'notes', 'v0.6.0');
    expect(u.status()).toMatchObject({ state: 'ready', next: '0.6.0' });
    // Its notes are kept for What's new after it installs.
    expect(downloaded).toEqual([['0.6.0', 'notes']]);
    u.check();
    await flush();
    expect(fetched).toHaveLength(2);
    expect(await u.install()).toBe(true);
    expect(f.calls.installs).toBe(1);
  });

  it("saves What's new under the installed version, never the release title", async () => {
    expect(downloadedVersion('0.6.0', null)).toBe('0.6.0');
    expect(downloadedVersion('v0.9.0-alpha.8', null)).toBe('0.9.0-alpha.8');
    expect(downloadedVersion('Strukt 0.9.0-alpha.8', null)).toBe('0.9.0-alpha.8');
    expect(downloadedVersion('Strukt', '0.9.0-alpha.8')).toBe('0.9.0-alpha.8');
    expect(downloadedVersion('', null)).toBeNull();
    expect(downloadedVersion(undefined, '1.0.0')).toBe('1.0.0');

    const f = fakeUpdater();
    const downloaded: [string, string][] = [];
    const u = createUpdater({
      updates: { ...ON, channel: 'alpha' },
      current: '0.9.0-alpha.7',
      autoUpdater: () => f.updater,
      onDownloaded: (v, n) => void downloaded.push([v, n]),
      fetchFeed: async () => feed('0.9.0-alpha.8'),
      schedule: () => () => {},
    });
    u.start();
    u.check();
    await flush();
    f.emit('update-downloaded', {}, 'notes', 'A release title');
    expect(u.status()).toMatchObject({ state: 'ready', next: '0.9.0-alpha.8' });
    expect(downloaded).toEqual([['0.9.0-alpha.8', 'notes']]);
  });

  it('never goes back to an older version the feed still lists', async () => {
    const f = fakeUpdater();
    const u = createUpdater({
      updates: { ...ON, channel: 'alpha' },
      current: '0.9.0-alpha.8',
      autoUpdater: () => f.updater,
      fetchFeed: async () => feed('0.9.0-alpha.7'),
      schedule: () => () => {},
    });
    u.start();
    u.check();
    await flush();
    expect(f.calls.checks).toBe(0);
    expect(u.status().state).toBe('up-to-date');
  });

  it('turns feed errors into a plain line without addresses', async () => {
    const f = fakeUpdater();
    let fail: Error = new Error(`Request to ${FEED} failed: 503\nstack…`);
    const u = createUpdater({
      updates: ON,
      current: '0.5.0',
      autoUpdater: () => f.updater,
      fetchFeed: async () => {
        throw fail;
      },
      schedule: () => () => {},
    });
    u.start();
    u.check();
    await flush();
    expect(u.status()).toMatchObject({ state: 'error', error: 'Request to the update feed failed: 503' });

    fail = new Error('ignored');
    const v = createUpdater({
      updates: ON,
      current: '0.5.0',
      autoUpdater: () => fakeUpdater().updater,
      fetchFeed: async () => '<html>',
      schedule: () => () => {},
    });
    v.start();
    v.check();
    await flush();
    expect(v.status()).toMatchObject({
      state: 'error',
      error: 'The update feed sent something that is not a feed.',
    });

    // Squirrel.Mac's own errors read the same way.
    f.emit('error', new Error(`Download from ${HOST}/releases/x.zip failed`));
    expect(u.status()).toMatchObject({ error: 'Download from the update feed failed' });
  });
});

/** The unsigned build's installer, scripted. */
function fakeInstaller(over: Partial<SelfInstallerLike> = {}) {
  const calls = { prepared: [] as string[], installs: 0 };
  const installer: SelfInstallerLike = {
    blocked: () => null,
    prepare: async (next) => void calls.prepared.push(`${next.version} ${next.sha256} ${next.size ?? ''}`),
    install: async () => void calls.installs++,
    ...over,
  };
  return { installer, calls };
}

const SELF = { ...ON, mode: 'self', channel: 'alpha' } as const;
const selfUpdater = (
  installer: SelfInstallerLike,
  served: unknown,
  extra: Partial<Parameters<typeof createUpdater>[0]> = {},
) =>
  createUpdater({
    updates: SELF,
    current: '0.9.0-alpha.7',
    autoUpdater: () => {
      throw new Error('Squirrel.Mac is never used in an unsigned build.');
    },
    selfInstaller: () => installer,
    fetchFeed: async () => served,
    schedule: () => () => {},
    now: () => 5,
    ...extra,
  });

describe('the unsigned updater', () => {
  it('downloads a newer version itself, keeps its notes, and swaps it in on restart', async () => {
    const { installer, calls } = fakeInstaller();
    const downloaded: [string, string][] = [];
    let relaunched = 0;
    const u = selfUpdater(installer, feed('0.9.0-alpha.8', { sha256: SHA, size: 9 }), {
      onDownloaded: (v, n) => void downloaded.push([v, n]),
      relaunch: () => void relaunched++,
    });
    u.start();
    expect(u.status()).toMatchObject({ state: 'idle', unsigned: true });
    u.check();
    await flush();
    expect(calls.prepared).toEqual([`0.9.0-alpha.8 ${SHA} 9`]);
    expect(u.status()).toMatchObject({ state: 'ready', next: '0.9.0-alpha.8', unsigned: true });
    // What's new after the swap: the version and notes come from the feed.
    expect(downloaded).toEqual([['0.9.0-alpha.8', 'n']]);
    expect(await u.install()).toBe(true);
    expect(calls.installs).toBe(1);
    expect(relaunched).toBe(1);
  });

  it('refuses an older or equal version without downloading anything', async () => {
    for (const v of ['0.9.0-alpha.7', '0.9.0-alpha.6', '0.8.0']) {
      const { installer, calls } = fakeInstaller();
      const u = selfUpdater(installer, feed(v, { sha256: SHA }));
      u.start();
      u.check();
      await flush();
      expect(u.status().state).toBe('up-to-date');
      expect(calls.prepared).toEqual([]);
    }
  });

  it('offers the download when this copy cannot replace itself', async () => {
    for (const reason of ['translocated', 'disk-image', 'read-only'] as const) {
      const { installer, calls } = fakeInstaller({ blocked: () => reason });
      const u = selfUpdater(installer, feed('0.9.0-alpha.8', { sha256: SHA }));
      u.start();
      u.check();
      await flush();
      expect(u.status()).toMatchObject({ state: 'manual', next: '0.9.0-alpha.8', manual: { reason } });
      expect(calls.prepared).toEqual([]);
      expect(await u.install()).toBe(false);
      expect(u.downloadPage()).toBe(`${HOST}/latest?mac=arm64&channel=stable`);
    }
  });

  it('never installs an update the feed gives no checksum for', async () => {
    const { installer, calls } = fakeInstaller();
    const u = selfUpdater(installer, feed('0.9.0-alpha.8'));
    u.start();
    u.check();
    await flush();
    expect(u.status()).toMatchObject({ state: 'manual', manual: { reason: 'no-checksum' } });
    expect(calls.prepared).toEqual([]);
  });

  it('turns a failed check (a hash mismatch) into the download, with the reason', async () => {
    const { installer } = fakeInstaller({
      prepare: async () => {
        throw new Error("The download doesn't match its checksum.");
      },
    });
    const u = selfUpdater(installer, feed('0.9.0-alpha.8', { sha256: SHA }));
    u.start();
    u.check();
    await flush();
    expect(u.status()).toMatchObject({
      state: 'manual',
      next: '0.9.0-alpha.8',
      manual: { reason: 'check-failed', detail: "The download doesn't match its checksum." },
    });
    expect(await u.install()).toBe(false);
  });

  it('keeps this version running and offers the download when the swap fails', async () => {
    let relaunched = 0;
    const { installer } = fakeInstaller({
      install: async () => {
        throw new Error('EACCES: permission denied');
      },
    });
    const u = selfUpdater(installer, feed('0.9.0-alpha.8', { sha256: SHA }), {
      relaunch: () => void relaunched++,
    });
    u.start();
    u.check();
    await flush();
    expect(u.status().state).toBe('ready');
    expect(await u.install()).toBe(false);
    expect(relaunched).toBe(0);
    expect(u.status()).toMatchObject({ state: 'manual', manual: { reason: 'install-failed' } });
  });

  it("takes the ZIP only from the feed's origin", async () => {
    const { installer, calls } = fakeInstaller();
    const other = feed('0.9.0-alpha.8', { sha256: SHA });
    other.releases[0]!.updateTo.url = 'https://elsewhere.example/x.zip';
    const u = selfUpdater(installer, other);
    u.start();
    u.check();
    await flush();
    expect(u.status()).toMatchObject({ state: 'error' });
    expect(calls.prepared).toEqual([]);
  });
});
