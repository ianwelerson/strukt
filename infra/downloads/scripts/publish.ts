/**
 * The release upload: puts one published release's DMGs and ZIPs on R2, then updates the channel
 * manifests, then removes versions no channel keeps. The order matters: the Worker only offers
 * what a manifest lists, and a manifest is written only after its files are in the bucket.
 * Running it again for the same release changes nothing.
 */
import {
  ARCHES,
  channelsFor,
  dmgName,
  fileKey,
  isSha256,
  isVersion,
  manifestKey,
  parseManifest,
  withRelease,
  zipName,
  type Channel,
  type ChannelManifest,
  type Release,
} from '../src/releases.ts';

export interface StoredObject {
  key: string;
  size: number;
}

/** The bucket, as the upload sees it (the AWS CLI against R2 in CI, a fake in tests). */
export interface Store {
  list(prefix: string): Promise<StoredObject[]>;
  getText(key: string): Promise<string | null>;
  putFile(key: string, path: string, contentType: string, cacheControl: string): Promise<void>;
  putText(key: string, body: string, contentType: string, cacheControl: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface LocalFile {
  path: string;
  size: number;
  /** Its SHA-256, lowercase hex. Needed for each ZIP: unsigned builds check updates with it. */
  sha256?: string;
}

export interface PublishInput {
  store: Store;
  version: string;
  /** stable for a release, alpha for a prerelease (the workflow's CHANNEL). */
  channel: Channel;
  /** The release's files on disk, by name. */
  files: Map<string, LocalFile>;
  notes: string;
  date: string;
  now: string;
  log?: (line: string) => void;
}

export interface PublishResult {
  channels: Channel[];
  uploaded: string[];
  skipped: string[];
  removed: string[];
  manifests: ChannelManifest[];
}

const IMMUTABLE = 'public, max-age=31536000, immutable';
const contentType = (name: string) =>
  name.endsWith('.dmg') ? 'application/x-apple-diskimage' : 'application/zip';
const sameRelease = (a: Release | undefined, b: Release) => !!a && JSON.stringify(a) === JSON.stringify(b);

export async function publishRelease(input: PublishInput): Promise<PublishResult> {
  const log = input.log ?? (() => {});
  const { store, version } = input;
  if (!isVersion(version)) throw new Error(`${version} is not a version like 0.9.0 or 0.9.0-alpha.7.`);
  if (input.channel !== 'alpha' && input.channel !== 'stable')
    throw new Error(`${String(input.channel)} is not a channel. Use alpha or stable.`);
  const channels = channelsFor(input.channel);

  const release: Release = { version, date: input.date, notes: input.notes, files: {} };
  for (const arch of ARCHES) {
    const dmg = dmgName(version, arch);
    const zip = zipName(version, arch);
    if (input.files.has(dmg) && input.files.has(zip)) {
      const local = input.files.get(zip)!;
      if (!isSha256(local.sha256)) throw new Error(`${zip} has no SHA-256. Every ZIP needs one.`);
      release.files[arch] = { dmg, zip, zipSha256: local.sha256, zipSize: local.size };
    } else if (input.files.has(dmg) || input.files.has(zip))
      throw new Error(`${version} has only one of ${dmg} and ${zip}. Both are needed.`);
  }
  if (!Object.keys(release.files).length)
    throw new Error(
      `No DMG and ZIP for ${version} (looked for ${dmgName(version, 'arm64')} and the others).`,
    );

  // 1. The files. One already on R2 at the same size is the same build (names carry the version).
  const stored = new Map((await store.list(`releases/${version}/`)).map((o) => [o.key, o.size]));
  const uploaded: string[] = [];
  const skipped: string[] = [];
  for (const f of Object.values(release.files))
    for (const name of [f.dmg, f.zip]) {
      const key = fileKey(version, name);
      const local = input.files.get(name)!;
      if (stored.get(key) === local.size) {
        log(`Already on R2: ${key}`);
        skipped.push(key);
        continue;
      }
      log(`Uploading ${key}`);
      await store.putFile(key, local.path, contentType(name), IMMUTABLE);
      uploaded.push(key);
    }

  // 2. The manifests, last. One that already lists this release as it is stays as it is.
  const manifests: ChannelManifest[] = [];
  for (const channel of ['stable', 'alpha'] as const) {
    const raw = await store.getText(manifestKey(channel));
    let current = parseManifest(null, channel);
    if (raw) {
      try {
        current = parseManifest(JSON.parse(raw), channel);
      } catch {
        throw new Error(`${manifestKey(channel)} on R2 is not valid JSON. Fix or remove it first.`);
      }
    }
    const listed = current.releases.find((r) => r.version === version);
    const next =
      channels.includes(channel) && !sameRelease(listed, release)
        ? withRelease(current, release, input.now)
        : current;
    if (next !== current) {
      log(`Writing ${manifestKey(channel)}: ${next.releases.map((r) => r.version).join(', ')}`);
      await store.putText(
        manifestKey(channel),
        `${JSON.stringify(next, null, 2)}\n`,
        'application/json',
        'no-cache',
      );
    }
    manifests.push(next);
  }

  // 3. Versions no channel keeps any more. Only release folders are ever touched.
  const keep = new Set(manifests.flatMap((m) => m.releases.map((r) => r.version)));
  const removed: string[] = [];
  for (const { key } of await store.list('releases/')) {
    const m = /^releases\/([^/]+)\/[^/]+$/.exec(key);
    if (!m || keep.has(m[1]!)) continue;
    log(`Removing ${key}`);
    await store.remove(key);
    removed.push(key);
  }
  return { channels, uploaded, skipped, removed, manifests };
}
