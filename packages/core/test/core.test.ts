import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  allocatePortBlock,
  copyFilesIntoSpace,
  detectProjects,
  insideRoot,
  installCommand,
  rewritePorts,
  workspaceGlobs,
} from '../src';

let tmp: string;
const put = async (rel: string, content: string) => {
  const f = path.join(tmp, rel);
  await mkdir(path.dirname(f), { recursive: true });
  await writeFile(f, content);
};
const pkg = (name: string, scripts: Record<string, string>) => JSON.stringify({ name, scripts });

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-core-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('project detection', () => {
  it('offers each runnable app and the whole repo, with icons and commands', async () => {
    await put(
      'pnpm-workspace.yaml',
      'packages:\n  - \'apps/*\'\n  - "packages/*"   # libraries\nonlyBuiltDependencies: []\n',
    );
    await put('pnpm-lock.yaml', '');
    await put('package.json', pkg('harbor', { dev: 'turbo dev', lint: 'turbo lint', test: 'turbo test' }));
    await put('apps/web/package.json', pkg('@harbor/web', { dev: 'next dev', lint: 'eslint .' }));
    await put('apps/web/public/favicon.ico', 'ico');
    await put('apps/api/package.json', pkg('@harbor/api', { dev: 'tsx watch src', test: 'vitest' }));
    await put('apps/board/package.json', pkg('@harbor/board', { dev: 'vite' }));
    await put('apps/board/public/favicon.svg', '<svg/>');
    await put('apps/docs/package.json', pkg('@harbor/docs', { dev: 'astro dev' }));
    await put('apps/storybook/package.json', pkg('@harbor/storybook', { storybook: 'storybook dev' }));
    await put('packages/ui/package.json', pkg('@harbor/ui', { build: 'tsc' }));

    const d = await detectProjects(tmp);
    const name = path.basename(tmp);
    expect(d.packageManager).toBe('pnpm');
    expect(d.monorepo).toBe(true);
    expect(d.projects.map((p) => p.name)).toEqual(['api', 'board', 'docs', 'storybook', 'web', name]);

    const byName = Object.fromEntries(d.projects.map((p) => [p.name, p]));
    expect(byName.api!.icon).toMatchObject({ kind: 'letter', letter: 'A' });
    expect(byName.web!.icon).toEqual({ kind: 'file', path: 'apps/web/public/favicon.ico' });
    expect(byName.board!.icon).toEqual({ kind: 'file', path: 'apps/board/public/favicon.svg' });
    expect(byName.web!.commands.run).toBe('pnpm --filter @harbor/web dev');
    expect(byName.storybook!.commands.run).toBe('pnpm --filter @harbor/storybook storybook');
    expect(byName.api!.commands.checks).toBe('pnpm --filter @harbor/api test');
    expect(byName[name]!).toMatchObject({ wholeRepo: true, appPath: '.' });
    expect(byName[name]!.commands).toEqual({
      setup: 'pnpm install --frozen-lockfile',
      run: 'pnpm run dev',
      checks: 'pnpm run lint && pnpm run test',
    });
  });

  it('treats a plain repo as one project', async () => {
    await put('package.json', pkg('site', { start: 'node server.js' }));
    await put('package-lock.json', '{}');
    const d = await detectProjects(tmp);
    expect(d.monorepo).toBe(false);
    expect(d.packageManager).toBe('npm');
    expect(d.projects).toHaveLength(1);
    expect(d.projects[0]!.commands).toMatchObject({ setup: 'npm ci', run: 'npm run start' });
  });

  it('installs without the lockfile flag when the repo has no lockfile yet', async () => {
    await put('package.json', pkg('fresh', { dev: 'vite' }));
    const d = await detectProjects(tmp);
    expect(d.projects[0]!.commands).toMatchObject({ setup: 'npm install', run: 'npm run dev' });
    expect(installCommand(tmp, 'pnpm')).toBe('pnpm install');
    expect(installCommand(tmp, 'yarn')).toBe('yarn install');
    await put('yarn.lock', '');
    expect(installCommand(tmp, 'yarn')).toBe('yarn install --immutable');
  });

  it('reads package.json workspaces too', async () => {
    await put('package.json', JSON.stringify({ workspaces: { packages: ['apps/*'] } }));
    expect(await workspaceGlobs(tmp)).toEqual(['apps/*']);
  });
});

describe('ports', () => {
  it('gives each space its own block', () => {
    expect(allocatePortBlock([])).toBe(40000);
    expect(allocatePortBlock([40000, 40010])).toBe(40020);
    expect(allocatePortBlock([40010])).toBe(40000);
    expect(() => allocatePortBlock([0, 10], 0, 20)).toThrow(/No free port block/);
  });

  it('rewrites port variables and leaves everything else', () => {
    const { text, ports } = rewritePorts(
      'PORT=3000\nAPI_PORT="4000" # api\nDATABASE_URL=postgres://localhost:5432/db\nexport VITE_PORT=5173\nNAME=web',
      56010,
    );
    expect(ports).toEqual({ PORT: 56010, API_PORT: 56011, VITE_PORT: 56012 });
    expect(text).toBe(
      'PORT=56010\nAPI_PORT="56011" # api\nDATABASE_URL=postgres://localhost:5432/db\nexport VITE_PORT=56012\nNAME=web',
    );
  });
});

describe('copying files into a space', () => {
  it('copies env files with the space ports and reports missing ones', async () => {
    await put('main/.env', 'PORT=3000\nSECRET=x\n');
    await put('main/apps/web/.env.local', 'NEXT_PORT=3001\n');
    await put('main/config.json', '{"a":1}');
    const r = await copyFilesIntoSpace(
      path.join(tmp, 'main'),
      path.join(tmp, 'space'),
      ['.env', 'apps/web/.env.local', 'config.json', '.env.test'],
      56020,
    );
    expect(r.copied).toEqual(['.env', 'apps/web/.env.local', 'config.json']);
    expect(r.missing).toEqual(['.env.test']);
    expect(r.ports).toEqual({ PORT: 56020, NEXT_PORT: 56021 });
    expect(await readFile(path.join(tmp, 'space/.env'), 'utf8')).toBe('PORT=56020\nSECRET=x\n');
  });

  it('refuses paths outside the project and does not follow symlinks', async () => {
    expect(() => insideRoot('/a/b', '../c')).toThrow(/leaves the project/);
    expect(() => insideRoot('/a/b', '/etc/passwd')).toThrow(/leaves the project/);
    await put('outside/secret', 'secret');
    await mkdir(path.join(tmp, 'main'), { recursive: true });
    await symlink(path.join(tmp, 'outside/secret'), path.join(tmp, 'main/.env'));
    const r = await copyFilesIntoSpace(path.join(tmp, 'main'), path.join(tmp, 'space'), ['.env'], 56000);
    expect(r.copied).toEqual([]);
    expect(r.missing).toEqual(['.env']);
  });
});

describe('symlinks committed on a branch', () => {
  it('never writes through a symlinked folder in the space', async () => {
    await put('main/.env', 'PORT=3000\n');
    await put('outside/keep.txt', 'x');
    await mkdir(path.join(tmp, 'space'), { recursive: true });
    await symlink(path.join(tmp, 'outside'), path.join(tmp, 'space/config'));
    const r = await copyFilesIntoSpace(path.join(tmp, 'main'), path.join(tmp, 'space'), ['.env'], 56000);
    expect(r.copied).toEqual(['.env']);
    await put('main/config/.env', 'PORT=1\n');
    await expect(
      copyFilesIntoSpace(path.join(tmp, 'main'), path.join(tmp, 'space'), ['config/.env'], 56000),
    ).rejects.toThrow(/symlink/);
    await expect(readFile(path.join(tmp, 'outside/.env'), 'utf8')).rejects.toThrow();
  });

  it('refuses to replace an existing file or follow a symlinked leaf', async () => {
    await put('main/.env', 'PORT=3000\n');
    await put('outside/target', 'original');
    await mkdir(path.join(tmp, 'space'), { recursive: true });
    await symlink(path.join(tmp, 'outside/target'), path.join(tmp, 'space/.env'));
    await expect(
      copyFilesIntoSpace(path.join(tmp, 'main'), path.join(tmp, 'space'), ['.env'], 56000),
    ).rejects.toThrow(/symlink/);
    expect(await readFile(path.join(tmp, 'outside/target'), 'utf8')).toBe('original');
  });

  it('does not read through a symlinked folder in the main checkout', async () => {
    await put('secret/.env', 'TOKEN=x\n');
    await mkdir(path.join(tmp, 'main'), { recursive: true });
    await symlink(path.join(tmp, 'secret'), path.join(tmp, 'main/cfg'));
    const r = await copyFilesIntoSpace(path.join(tmp, 'main'), path.join(tmp, 'space'), ['cfg/.env'], 56000);
    expect(r.missing).toEqual(['cfg/.env']);
  });
});
