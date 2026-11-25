import {
  compareVersions,
  type ManualUpdateReason,
  type UpdateOffReason,
  type UpdateStatus,
} from '@strukt/shared';

/**
 * Updates (D19.2, ADR 0022, ADR 0025): the app reads its channel's update feed from
 * downloads.strukt.app, a small `releases.json` per Mac type that the release upload keeps on R2.
 * A signed build hands a newer version to Squirrel.Mac. An unsigned test build can't use it
 * (Squirrel.Mac only installs an update signed like the running app), so it downloads, checks and
 * swaps in the update itself (selfUpdate.ts). Off when running from the sources, in a dev preview,
 * and without a feed.
 */
export const DOWNLOADS_URL = 'https://downloads.strukt.app';
/** The first check waits a little after launch; then every 4 hours. */
export const FIRST_CHECK_MS = 30_000;
export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/** alpha gets every prerelease and release; stable only releases. */
export type UpdateChannel = 'alpha' | 'stable';

export interface RequirementInput {
  packaged: boolean;
  signed: boolean;
  /** Where the update feeds live (`https://downloads.strukt.app`), or null for none. */
  updateUrl: string | null;
  /**
   * A test build made to update from a local feed (`STRUKT_UPDATE_TEST_URL` when packaging):
   * only then may the feed be `http://127.0.0.1:<port>`. Release checks refuse such a build.
   */
  testFeed?: boolean;
  preview: boolean;
  platform: string;
  arch: string;
  version: string;
  /** Where the app runs from; a translocated copy can't replace itself. */
  appPath: string;
  env: Readonly<Record<string, string | undefined>>;
}

/**
 * squirrel: a signed build, installed by Squirrel.Mac. self: an unsigned test build that
 * downloads, checks and installs the update itself (ADR 0025).
 */
export type UpdateMode = 'squirrel' | 'self';

export type UpdateModeInfo =
  | {
      on: true;
      mode: UpdateMode;
      feedUrl: string;
      channel: UpdateChannel;
      /** The feed's origin: an unsigned build downloads only from it. */
      origin: string;
      /** The newest DMG for this Mac and channel, for when this copy can't install it itself. */
      downloadUrl: string;
    }
  | { on: false; reason: UpdateOffReason };

/**
 * A feed address: an https origin, with no path, query or credentials. With `loopback` (a test
 * build made for a local feed) also `http://127.0.0.1:<port>`.
 */
export const isUpdateUrl = (url: string | null | undefined, loopback = false): url is string =>
  !!url &&
  (/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(url) || (loopback && /^http:\/\/127\.0\.0\.1:\d+$/.test(url)));

/**
 * The channel this app follows: STRUKT_UPDATE_CHANNEL when it names one, else alpha for a
 * prerelease (`0.9.0-alpha.7`) and stable for a release. Releases go to both channels, so an
 * alpha tester moves on to a release once it is newer.
 */
export function updateChannel(version: string, env: RequirementInput['env']): UpdateChannel {
  const asked = env.STRUKT_UPDATE_CHANNEL;
  if (asked === 'alpha' || asked === 'stable') return asked;
  return version.includes('-') ? 'alpha' : 'stable';
}

/** Whether this build may update itself, how, and from where. The first reason wins. */
export function updateMode(input: RequirementInput): UpdateModeInfo {
  if (!input.packaged) return { on: false, reason: 'development' };
  if (input.platform !== 'darwin') return { on: false, reason: 'test-build' };
  if (input.preview) return { on: false, reason: 'preview' };
  // Demo mode reaches no real service, the update feed included.
  if (input.env.STRUKT_DEMO === '1') return { on: false, reason: 'demo' };
  if (input.env.STRUKT_UPDATES === 'off') return { on: false, reason: 'turned-off' };
  // A local test feed only ever counts in an unsigned test build made for it.
  if (!isUpdateUrl(input.updateUrl, !input.signed && input.testFeed === true))
    return { on: false, reason: 'no-feed' };
  // A signed build stays off when translocated. An unsigned one checks and offers the download.
  if (input.signed && input.appPath.includes('/AppTranslocation/'))
    return { on: false, reason: 'translocated' };
  const channel = updateChannel(input.version, input.env);
  return {
    on: true,
    mode: input.signed ? 'squirrel' : 'self',
    channel,
    origin: input.updateUrl,
    feedUrl: feedUrl(input.updateUrl, channel, input.arch),
    downloadUrl: `${input.updateUrl}/latest?mac=${encodeURIComponent(input.arch)}&channel=${channel}`,
  };
}

/** The channel's feed for this Mac type: `/updates/<channel>/darwin-<arch>/releases.json`. */
export const feedUrl = (base: string, channel: UpdateChannel, arch: string): string =>
  `${base}/updates/${channel}/darwin-${arch}/releases.json`;

/** The newest release a feed offers. */
export interface FeedRelease {
  version: string;
  url: string;
  /** Its release notes, for What's new. */
  notes: string;
  /** The ZIP's SHA-256 and size (`updateTo.sha256`, `updateTo.size`), when the feed has them. */
  sha256?: string;
  size?: number;
}

/**
 * Reads a feed in Squirrel.Mac's JSON format (`currentRelease`, and `releases[].updateTo` with
 * the ZIP's address). Null when it isn't one. A channel with no release yet has an empty
 * `currentRelease`. The ZIP must be https, or on `origin` when one is given (unsigned builds
 * download only from the feed's own site).
 */
export function parseFeed(value: unknown, origin?: string): { current: FeedRelease | null } | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.currentRelease !== 'string' || !Array.isArray(v.releases)) return null;
  if (!v.currentRelease) return { current: null };
  const allowed = (url: string) => (origin ? url.startsWith(`${origin}/`) : url.startsWith('https://'));
  for (const r of v.releases as unknown[]) {
    const to = (r as { updateTo?: Record<string, unknown> } | null)?.updateTo;
    if (!to || to.version !== v.currentRelease || typeof to.url !== 'string' || !allowed(to.url)) continue;
    const sha = typeof to.sha256 === 'string' ? to.sha256.toLowerCase() : '';
    const size = to.size;
    return {
      current: {
        version: v.currentRelease,
        url: to.url,
        notes: typeof to.notes === 'string' ? to.notes : '',
        ...(/^[0-9a-f]{64}$/.test(sha) ? { sha256: sha } : {}),
        ...(typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? { size } : {}),
      },
    };
  }
  return null;
}

/**
 * The release to update to, or null when this version is as new or newer. Squirrel.Mac would
 * install any `currentRelease` that differs from the running one, so the app compares first and
 * never moves back to an older version.
 */
export function newerRelease(feed: { current: FeedRelease | null }, current: string): FeedRelease | null {
  const next = feed.current;
  return next && compareVersions(next.version, current) > 0 ? next : null;
}

/**
 * The downloaded update's version, for What's new: a version found in Squirrel.Mac's release
 * name (`0.6.0`, `v0.6.0`, even a title like `Strukt 0.6.0`), else the one the feed offered.
 * Never the name itself, so a title can't become the saved version.
 */
export function downloadedVersion(name: unknown, offered: string | null): string | null {
  const m =
    typeof name === 'string' ? /(?:^|[\sv])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(name.trim()) : null;
  return m?.[1] ?? offered;
}

/** Reads a feed. An unsigned build follows no redirect: the feed's site is the only evidence it has. */
const defaultFetchFeed = async (url: string, strict = false): Promise<unknown> => {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    cache: 'no-store',
    ...(strict ? { redirect: 'error' as const } : {}),
  });
  if (!res.ok) throw new Error(`The update feed answered ${res.status}.`);
  return res.json();
};

/** The part of Electron's autoUpdater the updater uses (a fake in tests). */
export interface AutoUpdaterLike {
  setFeedURL(options: { url: string; serverType?: 'json' | 'default' }): void;
  checkForUpdates(): void;
  quitAndInstall(): void;
  on(event: 'checking-for-update' | 'update-available' | 'update-not-available', l: () => void): unknown;
  on(event: 'error', l: (error: Error) => void): unknown;
  on(
    event: 'update-downloaded',
    l: (event: unknown, releaseNotes: string, releaseName: string) => void,
  ): unknown;
}

/** The unsigned build's installer (selfUpdate.ts, a fake in tests). */
export interface SelfInstallerLike {
  /** Why this copy can't replace itself, or null when it can. */
  blocked(): ManualUpdateReason | null;
  /** Downloads and checks the update. Throws with a plain line when a check fails. */
  prepare(next: { version: string; url: string; sha256: string; size?: number }): Promise<void>;
  /** Swaps the checked update in. Throws when it can't, with the running app back in place. */
  install(): Promise<void>;
  dispose?(): void;
}

export interface UpdaterDeps {
  updates: UpdateModeInfo;
  current: string;
  /** Electron's autoUpdater, only touched when a signed build has updates on. */
  autoUpdater: () => AutoUpdaterLike;
  /** The unsigned build's installer, only touched when an unsigned build has updates on. */
  selfInstaller?: () => SelfInstallerLike;
  /** Opens the new app after an unsigned build swapped it in, and quits this one. */
  relaunch?: () => void;
  now?: () => number;
  /** A downloaded update's version and release notes, kept for What's new after it installs. */
  onDownloaded?: (version: string, notes: string) => void;
  /** Runs `fn` after `ms`, and again every `every` ms; returns a stop function. */
  schedule?: (fn: () => void, ms: number, every: number) => () => void;
  /** Reads the feed's JSON (a fake in tests). */
  fetchFeed?: (url: string) => Promise<unknown>;
  log?: (message: string) => void;
}

const plainError = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  // Squirrel's messages are long and technical; keep the first line, without URLs.
  const first = (text.split('\n')[0] ?? '').replace(/https?:\/\/\S+/g, 'the update feed').trim();
  return first.slice(0, 200) || 'The update feed did not answer.';
};

const defaultSchedule = (fn: () => void, ms: number, every: number) => {
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(() => {
    fn();
    interval = setInterval(fn, every);
    interval.unref();
  }, ms);
  first.unref();
  return () => {
    clearTimeout(first);
    if (interval) clearInterval(interval);
  };
};

/**
 * Keeps the update state for Settings › Advanced: off with its reason, or idle, checking,
 * up to date, downloading, ready (installs on restart), manual (this copy can't install it, so
 * it offers the download) or a plain error. Downloads start by themselves once an update is
 * found. Installing is always your call.
 */
export function createUpdater(deps: UpdaterDeps) {
  const now = deps.now ?? Date.now;
  const mode = deps.updates;
  const self = mode.on && mode.mode === 'self';
  let status: UpdateStatus = mode.on
    ? { state: 'idle', current: deps.current, checkedAt: null, ...(self ? { unsigned: true } : {}) }
    : { state: 'off', reason: mode.reason, current: deps.current };
  let stop: (() => void) | undefined;
  let started = false;
  let updater: AutoUpdaterLike | undefined;
  let installer: SelfInstallerLike | undefined;
  const set = (next: Partial<Extract<UpdateStatus, { state: Exclude<UpdateStatus['state'], 'off'> }>>) => {
    if (status.state === 'off') return;
    const { manual: _m, error: _e, ...rest } = status;
    // A new state drops the last one's reason and error unless it brings its own.
    status = { ...(next.state ? rest : status), ...next } as UpdateStatus;
  };
  /** The version the feed offered, which is downloading. */
  let offered: string | null = null;
  const fail = (error: unknown) => set({ state: 'error', error: plainError(error), checkedAt: now() });
  const manual = (next: string, reason: ManualUpdateReason, detail?: string) =>
    set({ state: 'manual', next, checkedAt: now(), manual: { reason, ...(detail ? { detail } : {}) } });

  /** The unsigned build: check where it runs, then download and check the update itself. */
  async function prepareSelf(next: FeedRelease) {
    const i = installer!;
    const blocked = i.blocked();
    if (blocked) return manual(next.version, blocked);
    if (!next.sha256) return manual(next.version, 'no-checksum');
    set({ state: 'downloading', next: null, checkedAt: now() });
    try {
      await i.prepare({
        version: next.version,
        url: next.url,
        sha256: next.sha256,
        ...(next.size !== undefined ? { size: next.size } : {}),
      });
    } catch (error) {
      deps.log?.(`update ${next.version}: ${error instanceof Error ? error.message : String(error)}`);
      return manual(next.version, 'check-failed', plainError(error));
    }
    set({ state: 'ready', next: next.version, checkedAt: now() });
    if (next.notes.trim()) deps.onDownloaded?.(next.version, next.notes);
  }

  function check(): UpdateStatus {
    if (!started || !mode.on || status.state === 'off') return status;
    // A ready update stays ready; checking again would only download it twice.
    if (status.state === 'ready' || status.state === 'checking' || status.state === 'downloading')
      return status;
    set({ state: 'checking' });
    // The feed first: only a newer version goes on to be downloaded.
    void (deps.fetchFeed ?? ((url: string) => defaultFetchFeed(url, self)))(mode.feedUrl)
      .then(async (value) => {
        const feed = parseFeed(value, self ? mode.origin : undefined);
        if (!feed) throw new Error('The update feed sent something that is not a feed.');
        const next = newerRelease(feed, deps.current);
        if (!next) return set({ state: 'up-to-date', checkedAt: now() });
        offered = next.version;
        if (self) return prepareSelf(next);
        updater!.checkForUpdates();
      })
      .catch(fail);
    return status;
  }

  return {
    status: (): UpdateStatus => status,

    /** Wires the feed and the timer. Does nothing when updates are off. */
    start(): void {
      if (!mode.on || started) return;
      started = true;
      if (self) {
        installer = deps.selfInstaller?.();
        if (!installer) {
          started = false;
          return;
        }
      } else {
        const u = deps.autoUpdater();
        updater = u;
        u.on('checking-for-update', () => set({ state: 'checking' }));
        u.on('update-available', () => set({ state: 'downloading', checkedAt: now() }));
        u.on('update-not-available', () => set({ state: 'up-to-date', checkedAt: now() }));
        u.on('update-downloaded', (_e, notes, name) => {
          const next = downloadedVersion(name, offered);
          set({ state: 'ready', next, checkedAt: now() });
          if (next && typeof notes === 'string' && notes.trim()) deps.onDownloaded?.(next, notes);
        });
        u.on('error', fail);
        u.setFeedURL({ url: mode.feedUrl, serverType: 'json' });
      }
      stop = (deps.schedule ?? defaultSchedule)(() => void check(), FIRST_CHECK_MS, CHECK_EVERY_MS);
    },

    check,

    /**
     * Installs a downloaded update. The app opens again on the new version. The caller asks
     * first when work is running, like quitting does. Resolves false when nothing installed,
     * an unsigned build whose swap failed then offers the download instead.
     */
    async install(): Promise<boolean> {
      if (status.state !== 'ready') return false;
      if (updater) {
        stop?.();
        updater.quitAndInstall();
        return true;
      }
      if (!installer) return false;
      const next = status.next ?? offered ?? '';
      try {
        await installer.install();
      } catch (error) {
        deps.log?.(`install ${next}: ${error instanceof Error ? error.message : String(error)}`);
        manual(next, 'install-failed', plainError(error));
        return false;
      }
      stop?.();
      deps.relaunch?.();
      return true;
    },

    /** Where to download the newer version by hand: the site's newest DMG for this Mac. */
    downloadPage: (): string | null => (mode.on ? mode.downloadUrl : null),

    dispose(): void {
      stop?.();
      installer?.dispose?.();
    },
  };
}
export type Updater = ReturnType<typeof createUpdater>;
