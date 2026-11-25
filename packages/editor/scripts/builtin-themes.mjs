// Writes packages/editor/src/builtinThemes.json: the editor's built-in color themes (names,
// labels and workbench colors), read from the theme package the editor frame bundles. The
// engine reads them to show and apply a built-in theme without an editor open.
//
//   pnpm --filter @strukt/editor themes:generate
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinThemesFrom } from '../src/themeFiles.ts';

const here = dirname(fileURLToPath(import.meta.url));
const resources = join(
  here,
  '../../../apps/editor-frame/node_modules/@codingame/monaco-vscode-theme-defaults-default-extension/resources',
);
const out = join(here, '../src/builtinThemes.json');
writeFileSync(out, `${JSON.stringify(builtinThemesFrom(resources), null, 2)}\n`);
console.log(`Wrote ${out}`);
