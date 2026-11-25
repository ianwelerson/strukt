import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceGlobs, workspaceMembers } from '../src/projects/detect';

let tmp: string;
let repo: string;
const put = async (rel: string, content = '{}') => {
  const f = path.join(repo, rel);
  await mkdir(path.dirname(f), { recursive: true });
  await writeFile(f, content);
};

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'strukt-ws-')));
  repo = path.join(tmp, 'repo');
  await mkdir(repo);
});
afterEach(() => rm(tmp, { recursive: true, force: true }));

describe('workspace members', () => {
  it('reads pnpm-workspace.yaml as YAML: flow lists, comments, quotes and other keys', async () => {
    await put(
      'pnpm-workspace.yaml',
      '# workspace\npackages: [\'apps/*\', "libs/**"] # all\ncatalog:\n  react: ^19\n',
    );
    expect(await workspaceGlobs(repo)).toEqual(['apps/*', 'libs/**']);
    await put('pnpm-workspace.yaml', 'onlyBuiltDependencies:\n  - esbuild\npackages:\n  - apps/*   # apps\n');
    expect(await workspaceGlobs(repo)).toEqual(['apps/*']);
    await put('pnpm-workspace.yaml', 'packages: [unclosed');
    expect(await workspaceGlobs(repo)).toEqual([]);
  });

  it('expands **, nested and brace globs, and drops negations', async () => {
    await put(
      'pnpm-workspace.yaml',
      "packages:\n  - 'apps/*'\n  - 'libs/**'\n  - 'services/*/api'\n  - 'tools/{a,b}'\n  - '!libs/**/fixtures/**'\n  - '!apps/old'\n",
    );
    for (const p of [
      'apps/web',
      'apps/old',
      'libs/ui',
      'libs/data/client',
      'libs/data/client/fixtures/demo',
      'services/billing/api',
      'tools/a',
      'tools/b',
      'tools/c',
    ])
      await put(`${p}/package.json`);
    await put('apps/web/node_modules/dep/package.json');
    await put('libs/.cache/x/package.json');
    await put('apps/notes/README.md', 'no package');
    expect(await workspaceMembers(repo)).toEqual([
      'apps/web',
      'libs/data/client',
      'libs/ui',
      'services/billing/api',
      'tools/a',
      'tools/b',
    ]);
  });

  it('reads package.json workspaces and never leaves the repo', async () => {
    await put(
      'package.json',
      JSON.stringify({ workspaces: { packages: ['packages/**', '../outside', '/abs'] } }),
    );
    await put('packages/core/package.json');
    await mkdir(path.join(tmp, 'outside'), { recursive: true });
    await writeFile(path.join(tmp, 'outside', 'package.json'), '{}');
    await symlink(path.join(tmp, 'outside'), path.join(repo, 'packages', 'escape'));
    expect(await workspaceMembers(repo)).toEqual(['packages/core']);
  });
});
