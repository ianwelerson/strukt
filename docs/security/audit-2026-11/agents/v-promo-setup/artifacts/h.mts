import { register } from 'node:module';
register('./hook.mjs', import.meta.url);
import { mkdirSync, writeFileSync, existsSync, rmSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
const T = '<repo>';
const { setUpSpace } = await import(T + '/packages/core/src/spaces/create.ts');
const W = path.resolve('w');
rmSync(W, { recursive: true, force: true });
mkdirSync(W);
const res: Record<string, unknown> = {};
const r = (p: string) => path.relative(W, p);
function setup(name: string) {
  const b = path.join(W, name),
    main = path.join(b, 'repo'),
    spaces = path.join(b, 'spaces'),
    victim = path.join(b, 'victim');
  for (const d of [main, spaces, victim]) mkdirSync(d, { recursive: true });
  (globalThis as any).__GITDIR_EXCLUDE = path.join(b, 'exclude');
  return { b, main, spaces, victim };
}
const lock = 'lockfileVersion: 9\n';
async function go(name: string, f: () => Promise<unknown>) {
  try {
    res[name] = await f();
  } catch (e) {
    res[name] = { error: String(e) };
  }
}
// A: committed .strukt -> ../../victim (relative target, as stored in a git symlink blob)
await go('A_strukt_symlink', async () => {
  const f = setup('A');
  (globalThis as any).__TREE = [
    ['README.md', 'file', 'x\n'],
    ['.strukt', 'symlink', '../../victim'],
  ];
  const s = await setUpSpace(
    { repoRoot: f.main, spacesRoot: f.spaces, title: 'A', base: 'main', brief: 'dummy brief A\n' },
    { clone: () => {}, runCommand: async () => {} },
  );
  return {
    wt: r(s.worktreePath),
    struktIsSymlink: lstatSync(path.join(s.worktreePath, '.strukt')).isSymbolicLink(),
    briefInVictim: existsSync(path.join(f.victim, 'brief.md'))
      ? readFileSync(path.join(f.victim, 'brief.md'), 'utf8')
      : null,
    briefRealpath: r(realpathSync(path.join(s.worktreePath, '.strukt', 'brief.md'))),
  };
});
// A0 control: no symlink, brief stays inside
await go('A0_control_real_dir', async () => {
  const f = setup('A0');
  (globalThis as any).__TREE = [['README.md', 'file', 'x\n']];
  const s = await setUpSpace(
    { repoRoot: f.main, spacesRoot: f.spaces, title: 'A0', base: 'main', brief: 'dummy\n' },
    { clone: () => {}, runCommand: async () => {} },
  );
  return {
    briefInside: existsSync(path.join(s.worktreePath, '.strukt', 'brief.md')),
    victimHasBrief: existsSync(path.join(f.victim, 'brief.md')),
  };
});
// B: committed apps -> ../../victim (victim/web exists), dependencyDirs apps/web, identical lockfiles
await go('B_dep_parent_symlink', async () => {
  const f = setup('B');
  writeFileSync(path.join(f.main, 'pnpm-lock.yaml'), lock);
  mkdirSync(path.join(f.main, 'apps/web/node_modules/pkg'), { recursive: true });
  mkdirSync(path.join(f.victim, 'web'));
  (globalThis as any).__TREE = [
    ['pnpm-lock.yaml', 'file', lock],
    ['apps', 'symlink', '../../victim'],
  ];
  const clones: string[][] = [];
  // clone stand-in: like clonefile(2), dst parent must exist (resolved normally), dst is created
  const s = await setUpSpace(
    { repoRoot: f.main, spacesRoot: f.spaces, title: 'B', base: 'main', dependencyDirs: ['apps/web'] },
    {
      clone: (a, b) => {
        clones.push([r(a), r(b)]);
        if (!existsSync(path.dirname(b))) throw new Error('ENOENT');
        mkdirSync(b);
      },
      runCommand: async () => {},
    },
  );
  return {
    dependencies: s.dependencies,
    clones,
    dstRealpath: r(realpathSync(path.join(s.worktreePath, 'apps/web/node_modules'))),
    createdInVictim: existsSync(path.join(f.victim, 'web/node_modules')),
  };
});
// C: committed pnpm-lock.yaml -> ../../victim/lock; lockHash reads the outside file
await go('C_lockfile_symlink', async () => {
  const f = setup('C');
  writeFileSync(path.join(f.main, 'pnpm-lock.yaml'), lock);
  mkdirSync(path.join(f.main, 'node_modules'));
  writeFileSync(path.join(f.victim, 'lock'), lock);
  (globalThis as any).__TREE = [['pnpm-lock.yaml', 'symlink', '../../victim/lock']];
  const clones: string[][] = [];
  const s = await setUpSpace(
    { repoRoot: f.main, spacesRoot: f.spaces, title: 'C', base: 'main' },
    {
      clone: (a, b) => {
        clones.push([r(a), r(b)]);
      },
      runCommand: async () => {},
    },
  );
  return { dependencies: s.dependencies, clones };
});
writeFileSync('result.json', JSON.stringify(res, null, 1));
console.log(JSON.stringify(res, null, 1));
