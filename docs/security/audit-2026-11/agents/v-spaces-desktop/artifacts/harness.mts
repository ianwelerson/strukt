import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  symlinkSync,
  lstatSync,
  readdirSync,
} from 'node:fs';
import path from 'node:path';
const T = '<repo>';
const { copyFilesIntoSpace } = await import(T + '/packages/core/src/spaces/files.ts');
const { setUpSpace } = await import(T + '/packages/core/src/spaces/create.ts');
const FX = path.resolve('fx');
rmSync(FX, { recursive: true, force: true });
mkdirSync(FX);
const out: Record<string, unknown> = {};
const rel = (p: string) => path.relative(process.cwd(), p);
function fresh(name: string) {
  const b = path.join(FX, name);
  const main = path.join(b, 'main');
  const wt = path.join(b, 'space');
  const outside = path.join(b, 'outside');
  for (const d of [main, wt, outside]) mkdirSync(d, { recursive: true });
  return { b, main, wt, outside };
}
const run = async (name: string, fn: () => Promise<unknown>) => {
  try {
    out[name] = await fn();
  } catch (e) {
    out[name] = { error: String(e) };
  }
};
// 1a: destination leaf symlink (.env committed in base branch -> outside victim)
await run('1a_dst_leaf_symlink', async () => {
  const f = fresh('1a');
  writeFileSync(path.join(f.main, '.env'), 'TOKEN=dummy-1a\nPORT=3000\n');
  writeFileSync(path.join(f.outside, 'victim.txt'), 'ORIGINAL\n');
  symlinkSync(path.join(f.outside, 'victim.txt'), path.join(f.wt, '.env'));
  const r = await copyFilesIntoSpace(f.main, f.wt, ['.env'], 56000);
  return { r, victimNow: readFileSync(path.join(f.outside, 'victim.txt'), 'utf8') };
});
// 1b: destination parent symlink (conf -> outside dir), non-env file via copyFile
await run('1b_dst_parent_symlink', async () => {
  const f = fresh('1b');
  mkdirSync(path.join(f.main, 'conf'));
  writeFileSync(path.join(f.main, 'conf', 'local.json'), '{"k":"dummy-1b"}');
  symlinkSync(f.outside, path.join(f.wt, 'conf'));
  const r = await copyFilesIntoSpace(f.main, f.wt, ['conf/local.json'], 56000);
  return {
    r,
    createdOutside: existsSync(path.join(f.outside, 'local.json')),
    outsideListing: readdirSync(f.outside),
  };
});
// 1c: source parent symlink in main checkout (secrets -> outside)
await run('1c_src_parent_symlink', async () => {
  const f = fresh('1c');
  writeFileSync(path.join(f.outside, '.env'), 'OUTSIDE=dummy-1c\n');
  symlinkSync(f.outside, path.join(f.main, 'secrets'));
  const r = await copyFilesIntoSpace(f.main, f.wt, ['secrets/.env'], 56000);
  return { r, inSpace: readFileSync(path.join(f.wt, 'secrets', '.env'), 'utf8') };
});
// 1d: control: source leaf symlink is refused
await run('1d_src_leaf_symlink_control', async () => {
  const f = fresh('1d');
  writeFileSync(path.join(f.outside, 'x'), 'X');
  symlinkSync(path.join(f.outside, 'x'), path.join(f.main, '.env'));
  return copyFilesIntoSpace(f.main, f.wt, ['.env'], 56000);
});
// 2a: setUpSpace with committed .strukt -> outside dir; brief.md written outside
await run('2a_strukt_dir_symlink', async () => {
  const f = fresh('2a');
  const spaces = path.join(f.b, 'spaces');
  (globalThis as any).__WT_PLAN = [['.strukt', 'link', f.outside]];
  const r = await setUpSpace(
    { repoRoot: f.main, spacesRoot: spaces, title: 'Demo', base: 'main', brief: 'dummy brief 2a\n' },
    {
      clone: () => {
        throw new Error('no clone');
      },
      runCommand: async () => {},
    },
  );
  const bp = path.join(f.outside, 'brief.md');
  return {
    worktree: rel(r.worktreePath),
    briefOutside: existsSync(bp) ? readFileSync(bp, 'utf8') : null,
    struktIsLink: lstatSync(path.join(r.worktreePath, '.strukt')).isSymbolicLink(),
  };
});
// 2b: dependency dir parent symlink apps -> outside; clone destination resolves outside
await run('2b_dep_dir_parent_symlink', async () => {
  const f = fresh('2b');
  const spaces = path.join(f.b, 'spaces');
  writeFileSync(path.join(f.main, 'pnpm-lock.yaml'), 'lock: same\n');
  mkdirSync(path.join(f.main, 'apps', 'web', 'node_modules'), { recursive: true });
  mkdirSync(path.join(f.outside, 'web'), { recursive: true });
  (globalThis as any).__WT_PLAN = [
    ['pnpm-lock.yaml', 'file', 'lock: same\n'],
    ['apps', 'link', f.outside],
  ];
  const clones: string[][] = [];
  await setUpSpace(
    { repoRoot: f.main, spacesRoot: spaces, title: 'Dep', base: 'main', dependencyDirs: ['apps/web'] },
    {
      clone: (s, d) => {
        clones.push([rel(s), rel(d)]);
        mkdirSync(d);
      },
      runCommand: async () => {},
    },
  );
  return { clones, createdOutside: existsSync(path.join(f.outside, 'web', 'node_modules')) };
});
// 2c: lockfile symlink in worktree is followed by lockHash
await run('2c_lockfile_symlink_followed', async () => {
  const f = fresh('2c');
  const spaces = path.join(f.b, 'spaces');
  writeFileSync(path.join(f.main, 'pnpm-lock.yaml'), 'lock: same\n');
  writeFileSync(path.join(f.outside, 'lockcopy'), 'lock: same\n');
  mkdirSync(path.join(f.main, 'node_modules'));
  (globalThis as any).__WT_PLAN = [['pnpm-lock.yaml', 'link', path.join(f.outside, 'lockcopy')]];
  const clones: string[][] = [];
  const r = await setUpSpace(
    { repoRoot: f.main, spacesRoot: spaces, title: 'Lock', base: 'main' },
    {
      clone: (s, d) => {
        clones.push([rel(s), rel(d)]);
      },
      runCommand: async () => {},
    },
  );
  return { dependencies: r.dependencies, clones };
});
const json = JSON.stringify(out, null, 2);
writeFileSync('result.json', json);
console.log(json);
