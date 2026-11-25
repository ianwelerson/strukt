// Builds Strukt Dashboards into dist/: the worker (Strukt's dashboard spec, reads, templates,
// transforms and MCP and API connections) and two frames, the panel and the dashboard editor
// with Strukt's builder.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFrame, clean, esbuild, writeNotices, workerOptions } from '../shared/build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
clean(here);
await esbuild.build(
  workerOptions(join(here, 'src/worker/main.ts'), join(here, 'dist/worker.mjs'), {
    alias: { '@strukt/shared': join(here, 'src/worker/shared-shim.ts') },
  }),
);

// The frames run the kit's dashboard builder; the editor gives it a server's tools (KitHostProvider).
await buildFrame(here, 'src/frames/panel.html', 'src/panel-html.tsx', 'dist/panel', 'panel');
await buildFrame(here, 'src/frames/editor.html', 'src/editor/main.tsx', 'dist/editor', 'app');
if (process.env.STRUKT_RELEASE === '1') writeNotices(here, 'Strukt Dashboards');
console.log('Strukt Dashboards built in dist/');
