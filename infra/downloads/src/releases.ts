/**
 * Releases on R2: what the release upload writes and what the Worker reads.
 *
 * Layout in the bucket:
 *   releases/<version>/Strukt-<version>-<arch>.dmg         what people download
 *   releases/<version>/Strukt-darwin-<arch>-<version>.zip  what updates install from
 *   channels/<channel>.json                               the channel's manifest, newest first
 *
 * The upload writes a channel's manifest last, after every file it lists is in the bucket, so
 * the Worker never offers a file that isn't there yet.
 */

export const ARCHES = ['arm64', 'x64'] as const;
export type Arch = (typeof ARCHES)[number];
export const CHANNELS = ['alpha', 'stable'] as const;
export type Channel = (typeof CHANNELS)[number];

/** How many versions each channel keeps on R2. GitHub Releases keeps all of them. */
export const KEEP_PER_CHANNEL = 2;

export interface ReleaseFiles {
  dmg: string;
  zip: string;
  /**
   * The ZIP's SHA-256 (lowercase hex) and size in bytes, from the files the Downloads workflow
   * checked against SHA256SUMS.txt. Unsigned test builds install an update only when its ZIP
   * matches them (ADR 0025).
   */
  zipSha256?: string;
  zipSize?: number;
}

export const isSha256 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

export interface Release {
  version: string;
  /** When it was published, ISO 8601. */
  date: string;
  /** The release notes (Markdown), shown as What's new after an update. */
  notes: string;
  /** File names inside `releases/<version>/`, per Mac type. */
  files: Partial<Record<Arch, ReleaseFiles>>;
}

export interface ChannelManifest {
  channel: Channel;
  updatedAt: string;
  /** Newest first. */
  releases: Release[];
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export const isVersion = (v: string): boolean => VERSION.test(v);
export const isArch = (v: unknown): v is Arch => ARCHES.includes(v as Arch);
export const isChannel = (v: unknown): v is Channel => CHANNELS.includes(v as Channel);

/** Semantic version order: negative when a is older than b. A prerelease is older than its release. */
export function compareVersions(a: string, b: string): number {
  const pa = VERSION.exec(a);
  const pb = VERSION.exec(b);
  if (!pa || !pb) throw new Error(`Not a version: ${pa ? b : a}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return d;
  }
  const ra = pa[4];
  const rb = pb[4];
  if (!ra || !rb) return ra ? -1 : rb ? 1 : 0;
  const xa = ra.split('.');
  const xb = rb.split('.');
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    const ia = xa[i];
    const ib = xb[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const na = /^\d+$/.test(ia);
    const nb = /^\d+$/.test(ib);
    if (na && nb) {
      const d = Number(ia) - Number(ib);
      if (d) return d;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (ia !== ib) {
      return ia < ib ? -1 : 1;
    }
  }
  return 0;
}

/**
 * The manifests a release goes to, from its channel (the Downloads workflow's `CHANNEL`: stable
 * for a release, alpha for a prerelease). A stable release goes to alpha too, so alpha testers
 * move on to every newer release.
 */
export const channelsFor = (channel: Channel): Channel[] =>
  channel === 'stable' ? ['stable', 'alpha'] : ['alpha'];

/** The file names the release workflow gives each Mac type's builds. */
export const dmgName = (version: string, arch: Arch) => `Strukt-${version}-${arch}.dmg`;
export const zipName = (version: string, arch: Arch) => `Strukt-darwin-${arch}-${version}.zip`;
export const fileKey = (version: string, name: string) => `releases/${version}/${name}`;
/**
 * Where the updater fetches a ZIP: open without a sign-in, unlike `/releases/`, which is behind
 * Cloudflare Access while downloads aren't public. It serves only update ZIPs.
 */
export const updatePath = (version: string, name: string) => `updates/files/${version}/${name}`;
export const manifestKey = (channel: Channel) => `channels/${channel}.json`;

/** What a served file is: its version, Mac type, and whether it is a new download or an update. */
export interface FileInfo {
  version: string;
  arch: Arch;
  kind: 'download' | 'update';
  name: string;
}

/** Reads `releases/<version>/<name>`; null for anything that isn't a release file. */
export function parseFileKey(key: string): FileInfo | null {
  const m = /^releases\/([^/]+)\/([^/]+)$/.exec(key);
  if (!m) return null;
  const [, version, name] = m as unknown as [string, string, string];
  if (!isVersion(version)) return null;
  for (const arch of ARCHES) {
    if (name === dmgName(version, arch)) return { version, arch, kind: 'download', name };
    if (name === zipName(version, arch)) return { version, arch, kind: 'update', name };
  }
  return null;
}

/** Checks a manifest read from R2. Anything malformed is dropped, never served. */
export function parseManifest(value: unknown, channel: Channel): ChannelManifest {
  const empty: ChannelManifest = { channel, updatedAt: '', releases: [] };
  if (typeof value !== 'object' || value === null) return empty;
  const v = value as Record<string, unknown>;
  const releases: Release[] = [];
  for (const r of Array.isArray(v.releases) ? v.releases : []) {
    if (typeof r !== 'object' || r === null) continue;
    const rr = r as Record<string, unknown>;
    if (typeof rr.version !== 'string' || !isVersion(rr.version)) continue;
    const files: Release['files'] = {};
    const raw = (typeof rr.files === 'object' && rr.files !== null ? rr.files : {}) as Record<
      string,
      unknown
    >;
    for (const arch of ARCHES) {
      const f = raw[arch] as Record<string, unknown> | undefined;
      if (f && typeof f.dmg === 'string' && typeof f.zip === 'string')
        files[arch] = {
          dmg: f.dmg,
          zip: f.zip,
          ...(isSha256(f.zipSha256) ? { zipSha256: f.zipSha256 } : {}),
          ...(Number.isSafeInteger(f.zipSize) && (f.zipSize as number) > 0
            ? { zipSize: f.zipSize as number }
            : {}),
        };
    }
    releases.push({
      version: rr.version,
      date: typeof rr.date === 'string' ? rr.date : '',
      notes: typeof rr.notes === 'string' ? rr.notes : '',
      files,
    });
  }
  releases.sort((a, b) => compareVersions(b.version, a.version));
  return { channel, updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : '', releases };
}

/**
 * Adds (or replaces) a release and keeps the newest `keep`, plus each Mac type's newest release:
 * Intel Macs stay on the last release built for them (ADR 0060), so its files and feed stay up.
 */
export function withRelease(m: ChannelManifest, release: Release, now: string, keep = KEEP_PER_CHANNEL) {
  const all = [release, ...m.releases.filter((r) => r.version !== release.version)].sort((a, b) =>
    compareVersions(b.version, a.version),
  );
  const kept = new Set(all.slice(0, keep));
  for (const arch of ARCHES) {
    const newest = all.find((r) => r.files[arch]);
    if (newest) kept.add(newest);
  }
  const releases = all.filter((r) => kept.has(r));
  return { channel: m.channel, updatedAt: now, releases } satisfies ChannelManifest;
}

/** The newest release in a manifest that has builds for this Mac type. */
export const newestFor = (m: ChannelManifest, arch: Arch): Release | undefined =>
  m.releases.find((r) => r.files[arch]);

/**
 * The update feed for one Mac type: Squirrel.Mac's JSON format (Electron's autoUpdater with
 * `serverType: 'json'`). `currentRelease` is the newest version with a ZIP for this Mac.
 * `updateTo` also carries the ZIP's `sha256` and `size` when the manifest has them, for unsigned
 * test builds (ADR 0025). Squirrel.Mac reads only the keys it knows, so signed builds ignore them.
 */
export function squirrelFeed(m: ChannelManifest, arch: Arch, origin: string) {
  const releases = m.releases
    .filter((r) => r.files[arch])
    .map((r) => ({
      version: r.version,
      updateTo: {
        version: r.version,
        name: r.version,
        notes: r.notes,
        pub_date: r.date,
        url: `${origin}/${updatePath(r.version, r.files[arch]!.zip)}`,
        ...(r.files[arch]!.zipSha256 ? { sha256: r.files[arch]!.zipSha256 } : {}),
        ...(r.files[arch]!.zipSize ? { size: r.files[arch]!.zipSize } : {}),
      },
    }));
  return { currentRelease: releases[0]?.version ?? '', releases };
}
