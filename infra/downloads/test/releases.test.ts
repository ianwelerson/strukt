import { describe, expect, it } from 'vitest';
import {
  channelsFor,
  compareVersions,
  newestFor,
  parseFileKey,
  parseManifest,
  squirrelFeed,
  withRelease,
  type Release,
} from '../src/releases.ts';

const rel = (version: string, arches: ('arm64' | 'x64')[] = ['arm64', 'x64']): Release => ({
  version,
  date: '2026-11-07T00:00:00Z',
  notes: `notes ${version}`,
  files: Object.fromEntries(
    arches.map((a) => [a, { dmg: `Strukt-${version}-${a}.dmg`, zip: `Strukt-darwin-${a}-${version}.zip` }]),
  ),
});

describe('versions', () => {
  it('orders releases, prereleases and their numbers', () => {
    const sorted = [
      '1.0.0',
      '0.9.0-alpha.10',
      '0.9.0',
      '0.9.0-alpha.2',
      '0.9.0-beta.1',
      '0.10.0',
      '0.9.0-alpha',
    ];
    sorted.sort(compareVersions);
    expect(sorted).toEqual([
      '0.9.0-alpha',
      '0.9.0-alpha.2',
      '0.9.0-alpha.10',
      '0.9.0-beta.1',
      '0.9.0',
      '0.10.0',
      '1.0.0',
    ]);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(() => compareVersions('x', '1.0.0')).toThrow();
  });

  it('sends stable releases to both channels and prereleases to alpha', () => {
    expect(channelsFor('stable')).toEqual(['stable', 'alpha']);
    expect(channelsFor('alpha')).toEqual(['alpha']);
  });
});

describe('file keys', () => {
  it('knows DMGs as new downloads and ZIPs as updates', () => {
    expect(parseFileKey('releases/0.9.0-alpha.7/Strukt-0.9.0-alpha.7-arm64.dmg')).toEqual({
      version: '0.9.0-alpha.7',
      arch: 'arm64',
      kind: 'download',
      name: 'Strukt-0.9.0-alpha.7-arm64.dmg',
    });
    expect(parseFileKey('releases/1.0.0/Strukt-darwin-x64-1.0.0.zip')).toMatchObject({
      arch: 'x64',
      kind: 'update',
    });
  });

  it('refuses anything else', () => {
    expect(parseFileKey('releases/1.0.0/Strukt-0.9.0-arm64.dmg')).toBeNull();
    expect(parseFileKey('releases/1.0.0/SHA256SUMS.txt')).toBeNull();
    expect(parseFileKey('channels/alpha.json')).toBeNull();
    expect(parseFileKey('releases/../x/Strukt-x-arm64.dmg')).toBeNull();
    expect(parseFileKey('releases/1.0.0/a/Strukt-1.0.0-arm64.dmg')).toBeNull();
  });
});

describe('manifests', () => {
  it('drops malformed entries and sorts newest first', () => {
    const m = parseManifest(
      {
        updatedAt: 'now',
        releases: [
          rel('0.9.0-alpha.6'),
          { version: 'bad' },
          null,
          rel('0.9.0-alpha.7'),
          { version: '1.0.0', files: { arm64: { dmg: 1 } } },
        ],
      },
      'alpha',
    );
    expect(m.releases.map((r) => r.version)).toEqual(['1.0.0', '0.9.0-alpha.7', '0.9.0-alpha.6']);
    expect(m.releases[0]!.files).toEqual({});
    expect(parseManifest('junk', 'stable')).toEqual({ channel: 'stable', updatedAt: '', releases: [] });
  });

  it('keeps the newest two and replaces a version published again', () => {
    let m = parseManifest(null, 'alpha');
    for (const v of ['0.9.0-alpha.5', '0.9.0-alpha.6', '0.9.0-alpha.7']) m = withRelease(m, rel(v), 'now');
    expect(m.releases.map((r) => r.version)).toEqual(['0.9.0-alpha.7', '0.9.0-alpha.6']);
    m = withRelease(m, { ...rel('0.9.0-alpha.7'), notes: 'again' }, 'later');
    expect(m.releases.map((r) => r.notes)).toEqual(['again', 'notes 0.9.0-alpha.6']);
    expect(m.updatedAt).toBe('later');
  });

  it("keeps each Mac type's newest release after Apple silicon only releases (ADR 0060)", () => {
    let m = parseManifest(null, 'alpha');
    m = withRelease(m, rel('0.9.0-alpha.14'), 'now');
    m = withRelease(m, rel('0.9.0-alpha.15'), 'now');
    for (const v of ['0.9.0-alpha.16', '0.9.0-alpha.17', '0.9.0-alpha.18'])
      m = withRelease(m, rel(v, ['arm64']), 'now');
    expect(m.releases.map((r) => r.version)).toEqual(['0.9.0-alpha.18', '0.9.0-alpha.17', '0.9.0-alpha.15']);
    expect(newestFor(m, 'x64')?.version).toBe('0.9.0-alpha.15');
    expect(newestFor(m, 'arm64')?.version).toBe('0.9.0-alpha.18');
  });

  it('builds the update feed for one Mac type', () => {
    const m = parseManifest({ releases: [rel('0.9.0-alpha.7', ['x64']), rel('0.9.0-alpha.6')] }, 'alpha');
    expect(newestFor(m, 'arm64')?.version).toBe('0.9.0-alpha.6');
    expect(squirrelFeed(m, 'arm64', 'https://downloads.strukt.app')).toEqual({
      currentRelease: '0.9.0-alpha.6',
      releases: [
        {
          version: '0.9.0-alpha.6',
          updateTo: {
            version: '0.9.0-alpha.6',
            name: '0.9.0-alpha.6',
            notes: 'notes 0.9.0-alpha.6',
            pub_date: '2026-11-07T00:00:00Z',
            url: 'https://downloads.strukt.app/updates/files/0.9.0-alpha.6/Strukt-darwin-arm64-0.9.0-alpha.6.zip',
          },
        },
      ],
    });
    expect(squirrelFeed(parseManifest(null, 'stable'), 'x64', 'o')).toEqual({
      currentRelease: '',
      releases: [],
    });
  });

  it("carries the ZIP's SHA-256 and size beside Squirrel.Mac's keys, and drops a bad one", () => {
    const hash = 'ab'.repeat(32);
    const r = rel('0.9.0-alpha.8', ['arm64']);
    r.files.arm64 = { ...r.files.arm64!, zipSha256: hash, zipSize: 1234 };
    const m = parseManifest({ releases: [r] }, 'alpha');
    expect(m.releases[0]!.files.arm64).toMatchObject({ zipSha256: hash, zipSize: 1234 });
    const feed = squirrelFeed(m, 'arm64', 'https://downloads.strukt.app');
    expect(feed.releases[0]!.updateTo).toEqual({
      version: '0.9.0-alpha.8',
      name: '0.9.0-alpha.8',
      notes: 'notes 0.9.0-alpha.8',
      pub_date: '2026-11-07T00:00:00Z',
      url: 'https://downloads.strukt.app/updates/files/0.9.0-alpha.8/Strukt-darwin-arm64-0.9.0-alpha.8.zip',
      sha256: hash,
      size: 1234,
    });

    const bad = rel('0.9.0-alpha.8', ['arm64']);
    bad.files.arm64 = { ...bad.files.arm64!, zipSha256: 'XYZ', zipSize: -1 };
    const parsed = parseManifest({ releases: [bad] }, 'alpha');
    expect(parsed.releases[0]!.files.arm64).toEqual({
      dmg: 'Strukt-0.9.0-alpha.8-arm64.dmg',
      zip: 'Strukt-darwin-arm64-0.9.0-alpha.8.zip',
    });
    expect(squirrelFeed(parsed, 'arm64', 'o').releases[0]!.updateTo).not.toHaveProperty('sha256');
  });
});
