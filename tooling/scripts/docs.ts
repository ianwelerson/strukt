// Writes the generated pages of the user docs (docs/user/reference/). See tooling/docs/generate.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generatedPages, ROOT } from '../docs/generate';

for (const [path, text] of Object.entries(await generatedPages())) {
  mkdirSync(dirname(join(ROOT, path)), { recursive: true });
  writeFileSync(join(ROOT, path), text);
  console.log(`Wrote ${path}`);
}
// The router keeps handles open (timers, the database module); the pages are written.
process.exit(0);
