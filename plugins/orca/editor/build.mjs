// Builds Strukt Editor into dist/: the worker and the VS Code panel.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrame, clean, esbuild, writeNotices, workerOptions } from '../shared/build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
clean(here);
await esbuild.build(workerOptions(join(here, 'src/worker.ts'), join(here, 'dist/worker.mjs')));
await buildFrame(here, 'src/frames/panel.html', 'src/panel-html.tsx', 'dist/panel', 'panel');
if (process.env.STRUKT_RELEASE === '1') writeNotices(here, 'Strukt Editor');
console.log('Strukt Editor built in dist/');
