// What every skill's tests share: `@strukt/<package>/<file>` resolves to the package's source, as
// the skills' builds resolve it, so a test runs the same code the page bundles.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = fileURLToPath(new URL('.', import.meta.url));
const packages = resolve(skills, '../packages');

export const struktAliases = [
  { find: /^@strukt\/skills-shared\/(.+)$/, replacement: `${skills}shared/src/$1` },
  { find: /^@strukt\/ui-kit\/dashboard$/, replacement: `${packages}/ui-kit/src/dashboard/index.ts` },
  { find: /^@strukt\/(core|shared|ui-kit)\/(?!browser$)(.+)$/, replacement: `${packages}/$1/src/$2` },
];
