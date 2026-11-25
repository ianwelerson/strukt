/**
 * A project's logo (R3-6): an image already in the repo is used where it is, by its path, saved
 * in the project's `.strukt/` file. One from elsewhere is copied into `.strukt/icons/`. A picked
 * image that went away falls back to the detected icon. Real temp folders.
 */
import { openDatabase, type Database } from '@strukt/db';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from '../src';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 0xff]);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';
let base: string;
let repo: string;
let database: Database;
let core: Core;
const put = (rel: string, data: string | Buffer) => {
  mkdirSync(join(repo, rel, '..'), { recursive: true });
  writeFileSync(join(repo, rel), data);
};
const saved = () =>
  (JSON.parse(readFileSync(join(repo, '.strukt', 'project.json'), 'utf8')) as { project?: { icon?: string } })
    .project;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-icon-')));
  repo = join(base, 'repo');
  mkdirSync(repo);
  database = openDatabase({ file: ':memory:' });
  core = createCore(database);
});

afterEach(async () => {
  await core.shutdown();
  database.close();
  rmSync(base, { recursive: true, force: true });
});

describe('a project logo from the repo', () => {
  it('finds logo and favicon images, skipping dependencies and build output', async () => {
    put('public/favicon.svg', SVG);
    put('src/assets/logo.png', PNG);
    put('docs/brand/logo-dark.svg', SVG);
    put('src/assets/photo.png', PNG);
    put('node_modules/pkg/logo.png', PNG);
    put('dist/logo.png', PNG);
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    const found = await core.projects.iconCandidates({ projectId: p.id });
    expect(found.map((c) => c.path)).toEqual([
      'public/favicon.svg',
      'docs/brand/logo-dark.svg',
      'src/assets/logo.png',
    ]);
    expect(found[0]!.dataUrl).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it('uses an image in the repo by its path, saved in .strukt/, with no copy', async () => {
    put('src/assets/logo.png', PNG);
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    const set = await core.projects.useRepoIcon({ projectId: p.id, path: 'src/assets/logo.png' });
    expect(set.icon).toEqual({ kind: 'file', path: 'src/assets/logo.png', chosen: true });
    expect(saved()).toEqual({ icon: 'src/assets/logo.png' });
    expect((await core.projects.icon({ projectId: p.id }))?.dataUrl).toBe(
      `data:image/png;base64,${PNG.toString('base64')}`,
    );
    // Back to the detected icon: the path leaves the file too.
    const reset = await core.projects.setLogo({ projectId: p.id, file: null });
    expect(reset.icon?.kind).toBe('letter');
    expect(existsSync(join(repo, '.strukt', 'project.json'))).toBe(false);
  });

  it('refuses paths outside the repo, links, local files and non-images', async () => {
    put('README.md', '# hi');
    put('.strukt/local/me.png', PNG);
    writeFileSync(join(base, 'outside.png'), PNG);
    symlinkSync(join(base, 'outside.png'), join(repo, 'linked.png'));
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    const use = (path: string) => core.projects.useRepoIcon({ projectId: p.id, path });
    await expect(use('../outside.png')).rejects.toThrow(/inside the repo/);
    await expect(use('/etc/x.png')).rejects.toThrow(/inside the repo/);
    await expect(use('linked.png')).rejects.toThrow(/isn’t an image in the repo/);
    await expect(use('README.md')).rejects.toThrow(/Pick a PNG/);
    await expect(use('.strukt/local/me.png')).rejects.toThrow(/stay on this Mac/);
    await expect(use('missing.png')).rejects.toThrow(/isn’t an image in the repo/);
  });

  it('picking a file inside the repo uses it in place; one from elsewhere is copied', async () => {
    put('public/brand.svg', SVG);
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    const inRepo = await core.projects.setLogo({ projectId: p.id, file: join(repo, 'public', 'brand.svg') });
    expect(inRepo.icon).toEqual({ kind: 'file', path: 'public/brand.svg', chosen: true });
    const outside = join(base, 'logo.png');
    writeFileSync(outside, PNG);
    const copied = await core.projects.setLogo({ projectId: p.id, file: outside });
    expect(copied.icon).toEqual({ kind: 'file', path: '.strukt/icons/project.png', chosen: true });
    expect(readFileSync(join(repo, '.strukt', 'icons', 'project.png')).equals(PNG)).toBe(true);
    expect(saved()).toEqual({ icon: '.strukt/icons/project.png' });
  });

  it('falls back to the detected icon, with a note, when the picked image is gone', async () => {
    put('public/favicon.svg', SVG);
    put('art/logo.png', PNG);
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    await core.projects.useRepoIcon({ projectId: p.id, path: 'art/logo.png' });
    expect(core.projects.summary(p.id).iconMissing).toBeUndefined();
    rmSync(join(repo, 'art'), { recursive: true });
    expect(core.projects.summary(p.id).iconMissing).toBe(true);
    expect((await core.projects.icon({ projectId: p.id }))?.dataUrl).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it('a teammate who adds the repo gets the saved logo', async () => {
    put('package.json', JSON.stringify({ name: 'shop', scripts: { dev: 'vite' } }));
    put('art/logo.png', PNG);
    put('.strukt/project.json', JSON.stringify({ project: { name: 'Shop', icon: 'art/logo.png' } }));
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    const [added] = await core.projects.add({ repoPath: repo });
    expect(added!.icon).toEqual({ kind: 'file', path: 'art/logo.png', chosen: true });
  });
});
