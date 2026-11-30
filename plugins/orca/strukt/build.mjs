// Builds the Strukt plugin into dist/: the worker (Strukt's governor runtime, queue and workflows,
// bundled from the workspace) and two frames, the Strukt panel and the board.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrame, clean, esbuild, writeNotices, workerOptions } from '../shared/build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// The Orca soak's fixtures (pnpm orca:soak) are read only by development builds: a release build
// compiles that path out.
const define = { __STRUKT_SOAK__: process.env.STRUKT_RELEASE === '1' ? 'false' : 'true' };
const shims = {
  '@strukt/shared': join(here, 'src/worker/shared-shim.ts'),
  '@strukt/native-darwin': join(here, 'src/worker/native-shim.ts'),
};
clean(here);
await esbuild.build(
  workerOptions(join(here, 'src/worker/main.ts'), join(here, 'dist/worker.mjs'), { alias: shims, define }),
);
// Parts of the worker on their own, for their tests (not shipped).
if (process.env.STRUKT_RELEASE !== '1')
  for (const name of ['governor', 'triggers', 'retarget', 'trackers', 'macos', 'today'])
    await esbuild.build(
      workerOptions(join(here, `src/worker/${name}.ts`), join(here, `dist/test/${name}.mjs`), {
        alias: shims,
        define,
      }),
    );

// The frames use the kit's workflow editor, with the kit's own prompt field.
await buildFrame(here, 'src/frames/board.html', 'src/board/main.tsx', 'dist/board', 'board');
await buildFrame(here, 'src/frames/strukt.html', 'src/panels/strukt.tsx', 'dist/strukt', 'strukt');
if (process.env.STRUKT_RELEASE === '1') writeNotices(here, 'Strukt');
console.log('Strukt built in dist/');
