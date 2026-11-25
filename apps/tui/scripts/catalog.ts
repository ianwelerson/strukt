// Regenerates src/catalog.json from the router.
import { writeFileSync } from 'node:fs';
import { buildCatalog } from '../src/catalog-build';

const file = new URL('../src/catalog.json', import.meta.url);
writeFileSync(file, `${JSON.stringify(buildCatalog(), null, 2)}\n`);
console.log(`Wrote ${file.pathname}`);
