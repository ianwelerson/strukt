import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { publishRelease, type LocalFile, type Store } from '../scripts/publish.ts';
import { awsStore, parseSums, readLocalFiles } from '../scripts/upload.ts';
import type { Channel } from '../src/releases.ts';

function memoryStore(initial: Record<string, string> = {}) {
  const objects = new Map(Object.entries(initial));
  const order: string[] = [];
  const store: Store = {
    list: async (prefix) =>
      [...objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, v]) => ({ key, size: v.length })),
    getText: async (key) => objects.get(key) ?? null,
    putFile: async (key, path) => {
      order.push(`put ${key}`);
      // Stands in for the file's bytes: its path, padded to the size the test gives it.
      objects.set(key, path.padEnd(100, '.'));
    },
    putText: async (key, body) => {
      order.push(`put ${key}`);
      objects.set(key, body);
    },
    remove: async (key) => {
      order.push(`rm ${key}`);
      objects.delete(key);
    },
  };
  return { store, objects, order };
}

const HASH = 'c0'.repeat(32);
const filesFor = (v: string, arches = ['arm64', 'x64']) =>
  new Map<string, LocalFile>(
    arches.flatMap((a) =>
      [`Strukt-${v}-${a}.dmg`, `Strukt-darwin-${a}-${v}.zip`].map(
        (n) => [n, { path: `/dist/${n}`, size: 100, sha256: HASH }] as const,
      ),
    ),
  );
const channelOf = (v: string): Channel => (v.includes('-') ? 'alpha' : 'stable');
const publish = (store: Store, version: string, files = filesFor(version), channel = channelOf(version)) =>
  publishRelease({ store, version, channel, files, notes: `n ${version}`, date: 'd', now: 'now' });

describe('the release upload', () => {
  it('uploads the files first and writes the manifest last', async () => {
    const { store, objects, order } = memoryStore();
    const r = await publish(store, '0.9.0-alpha.7');
    expect(r.channels).toEqual(['alpha']);
    expect(order.at(-1)).toBe('put channels/alpha.json');
    expect(order.filter((o) => o.startsWith('put releases/'))).toHaveLength(4);
    expect(objects.has('channels/stable.json')).toBe(false);
    const alpha = JSON.parse(objects.get('channels/alpha.json')!);
    expect(alpha.releases[0]).toMatchObject({ version: '0.9.0-alpha.7', notes: 'n 0.9.0-alpha.7' });
    expect(alpha.releases[0].files.x64).toEqual({
      dmg: 'Strukt-0.9.0-alpha.7-x64.dmg',
      zip: 'Strukt-darwin-x64-0.9.0-alpha.7.zip',
      zipSha256: HASH,
      zipSize: 100,
    });
  });

  it('refuses a ZIP without its SHA-256, which unsigned builds check updates with', async () => {
    const { store, order } = memoryStore();
    const files = filesFor('0.9.0-alpha.7');
    files.set('Strukt-darwin-arm64-0.9.0-alpha.7.zip', { path: '/dist/a.zip', size: 100 });
    await expect(publish(store, '0.9.0-alpha.7', files)).rejects.toThrow(/has no SHA-256/);
    expect(order).toEqual([]);
  });

  it('changes nothing when the same release runs again', async () => {
    const { store, order } = memoryStore();
    await publish(store, '0.9.0-alpha.7');
    order.length = 0;
    const again = await publish(store, '0.9.0-alpha.7');
    expect(order).toEqual([]);
    expect(again.skipped).toHaveLength(4);
    expect(again.uploaded).toEqual([]);
  });

  it('uploads again a file whose size differs, and rewrites changed notes', async () => {
    const { store, order } = memoryStore();
    await publish(store, '0.9.0-alpha.7');
    order.length = 0;
    const files = filesFor('0.9.0-alpha.7');
    files.set('Strukt-0.9.0-alpha.7-arm64.dmg', { path: '/dist/new.dmg', size: 7 });
    await publishRelease({
      store,
      version: '0.9.0-alpha.7',
      channel: 'alpha',
      files,
      notes: 'fixed',
      date: 'd',
      now: 'n2',
    });
    expect(order).toEqual([
      'put releases/0.9.0-alpha.7/Strukt-0.9.0-alpha.7-arm64.dmg',
      'put channels/alpha.json',
    ]);
  });

  it('sends test versions to alpha, as the workflow says', async () => {
    const { store, objects } = memoryStore();
    const r = await publish(store, '0.9.1-test.2');
    expect(r.channels).toEqual(['alpha']);
    expect(JSON.parse(objects.get('channels/alpha.json')!).releases[0].version).toBe('0.9.1-test.2');
  });

  it('keeps two versions per channel and removes the rest from R2', async () => {
    const { store, objects } = memoryStore({ 'other/keep.txt': 'x' });
    for (const v of ['0.9.0-alpha.5', '0.9.0-alpha.6', '1.0.0', '1.0.1-alpha.1', '1.0.1-alpha.2'])
      await publish(store, v);
    const versions = (c: string) =>
      JSON.parse(objects.get(`channels/${c}.json`)!).releases.map((r: { version: string }) => r.version);
    expect(versions('alpha')).toEqual(['1.0.1-alpha.2', '1.0.1-alpha.1']);
    expect(versions('stable')).toEqual(['1.0.0']);
    const folders = new Set(
      [...objects.keys()].filter((k) => k.startsWith('releases/')).map((k) => k.split('/')[1]),
    );
    expect(folders).toEqual(new Set(['1.0.0', '1.0.1-alpha.1', '1.0.1-alpha.2']));
    // Nothing outside release folders is touched.
    expect(objects.get('other/keep.txt')).toBe('x');
  });

  it('accepts one Mac type, but not half of one', async () => {
    const { store, objects } = memoryStore();
    await publish(store, '1.0.0', filesFor('1.0.0', ['arm64']));
    expect(Object.keys(JSON.parse(objects.get('channels/stable.json')!).releases[0].files)).toEqual([
      'arm64',
    ]);
    const half = filesFor('1.0.1');
    half.delete('Strukt-darwin-x64-1.0.1.zip');
    await expect(publish(store, '1.0.1', half)).rejects.toThrow(/Both are needed/);
    await expect(publish(store, '1.0.2', new Map())).rejects.toThrow(/No DMG and ZIP/);
    await expect(publish(store, 'v1', new Map())).rejects.toThrow(/not a version/);
    await expect(publish(store, '1.0.3', filesFor('1.0.3'), 'beta' as Channel)).rejects.toThrow(
      /not a channel/,
    );
  });

  it('stops before writing over a manifest it cannot read', async () => {
    const { store, order } = memoryStore({ 'channels/alpha.json': '{nope' });
    await expect(publish(store, '0.9.0-alpha.8')).rejects.toThrow(/not valid JSON/);
    expect(order.some((o) => o.includes('channels/'))).toBe(false);
  });
});

describe("the release's files", () => {
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const dirWith = (files: Record<string, string>) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'strukt-upload-'));
    for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body);
    return dir;
  };

  it('hashes each DMG and ZIP itself and checks it against SHA256SUMS.txt', async () => {
    const zip = 'Strukt-darwin-arm64-1.0.0.zip';
    const dmg = 'Strukt-1.0.0-arm64.dmg';
    const dir = dirWith({
      [zip]: 'zip bytes',
      [dmg]: 'dmg bytes',
      'notes.txt': 'skipped',
      'SHA256SUMS.txt': `${sha('zip bytes')}  ${zip}\n${sha('dmg bytes')} *${dmg}\n`,
    });
    try {
      const files = await readLocalFiles(dir);
      expect([...files.keys()]).toEqual([dmg, zip]);
      expect(files.get(zip)).toEqual({ path: path.join(dir, zip), size: 9, sha256: sha('zip bytes') });
      // What the upload then writes in the manifest and the feed.
      const { store, objects } = memoryStore();
      await publishRelease({
        store,
        version: '1.0.0',
        channel: 'stable',
        files,
        notes: '',
        date: 'd',
        now: 'n',
      });
      const stable = JSON.parse(objects.get('channels/stable.json')!);
      expect(stable.releases[0].files.arm64).toMatchObject({ zipSha256: sha('zip bytes'), zipSize: 9 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stops when a file does not match its checksum line', async () => {
    const zip = 'Strukt-darwin-arm64-1.0.0.zip';
    const dir = dirWith({ [zip]: 'changed', 'SHA256SUMS.txt': `${sha('zip bytes')}  ${zip}\n` });
    try {
      await expect(readLocalFiles(dir)).rejects.toThrow(/does not match SHA256SUMS.txt/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads both checksum line styles', () => {
    const a = 'A'.repeat(64);
    expect(parseSums(`${a}  dist/x.zip\nnot a line\n${'b'.repeat(64)} *y.dmg`)).toEqual(
      new Map([
        ['x.zip', 'a'.repeat(64)],
        ['y.dmg', 'b'.repeat(64)],
      ]),
    );
  });
});

describe('the R2 store', () => {
  it('drives the AWS CLI with the bucket and keys it is given', async () => {
    const calls: string[][] = [];
    const store = awsStore('strukt', async (args) => {
      calls.push(args);
      if (args[1] === 'list-objects-v2')
        return JSON.stringify({ Contents: [{ Key: 'releases/1.0.0/a', Size: 5 }] });
      if (args[1] === 'get-object') throw new Error('An error occurred (NoSuchKey) when calling GetObject');
      return '';
    });
    expect(await store.list('releases/')).toEqual([{ key: 'releases/1.0.0/a', size: 5 }]);
    expect(await store.getText('channels/alpha.json')).toBeNull();
    await store.putFile('releases/1.0.0/a.dmg', '/dist/a.dmg', 'application/x-apple-diskimage', 'immutable');
    await store.remove('releases/0.9.0/a.dmg');
    expect(calls[2]).toEqual([
      's3',
      'cp',
      '/dist/a.dmg',
      's3://strukt/releases/1.0.0/a.dmg',
      '--content-type',
      'application/x-apple-diskimage',
      '--cache-control',
      'immutable',
      '--only-show-errors',
    ]);
    expect(calls[3]).toEqual(['s3', 'rm', 's3://strukt/releases/0.9.0/a.dmg', '--only-show-errors']);
  });
});
