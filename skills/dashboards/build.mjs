// Builds the dashboards skill into dist/dashboards/, the folder every install route ships:
// SKILL.md and references/ (written and generated), scripts/ (check-spec, build-page,
// local-state, repo-config: one Node file each, nothing to install), assets/ (the page's script and
// stylesheet: Strukt's engine and the UI kit's widgets with React), the LICENSE and the
// third-party notices. Nothing is minified and there are no source maps, so the code a developer
// installs is the code they can read.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MAX_PAGE_BYTES } from './build.config.mjs';
import { collector, esbuild, pageOptions, repo, scriptOptions, writeNotices } from '../shared/build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const out = join(here, 'dist', 'dashboards');

const engine = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
})();

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'assets'), { recursive: true });

// The page: one script and one stylesheet.
const page = collector();
await esbuild.build(
  pageOptions(join(here, 'src/page/main.tsx'), join(out, 'assets/page.js'), { plugins: [page.plugin] }),
);
const size = statSync(join(out, 'assets/page.js')).size;
if (size > MAX_PAGE_BYTES)
  throw new Error(`assets/page.js is ${size} bytes, over the ${MAX_PAGE_BYTES} limit.`);

// The scripts the skill runs.
const define = { SKILL_VERSION: JSON.stringify(pkg.version), ENGINE_COMMIT: JSON.stringify(engine) };
const scripts = collector();
for (const name of ['check-spec', 'build-page', 'local-state', 'repo-config'])
  await esbuild.build(
    scriptOptions(join(here, `src/scripts/${name}.ts`), join(out, `scripts/${name}.mjs`), {
      define,
      plugins: [scripts.plugin],
    }),
  );

// SKILL.md with its version and engine filled in, the written references, then the generated ones.
cpSync(join(here, 'skill'), out, { recursive: true });
const skillMd = join(out, 'SKILL.md');
writeFileSync(
  skillMd,
  readFileSync(skillMd, 'utf8').replaceAll('{{version}}', pkg.version).replaceAll('{{engine}}', engine),
);
const tmp = mkdtempSync(join(os.tmpdir(), 'strukt-skill-refs-'));
await esbuild.build(
  scriptOptions(join(here, 'src/scripts/references.ts'), join(tmp, 'refs.mjs'), { banner: {} }),
);
const refs = await import(pathToFileURL(join(tmp, 'refs.mjs')).href);
writeFileSync(join(out, 'references/widgets.md'), refs.widgetsMarkdown());
writeFileSync(join(out, 'references/spec.schema.json'), refs.specSchemaJson());
rmSync(tmp, { recursive: true, force: true });

cpSync(join(here, 'LICENSE'), join(out, 'LICENSE'));
const bundled = writeNotices(join(out, 'THIRD_PARTY_NOTICES.md'), 'Strukt Dashboards', [
  ...page.files,
  ...scripts.files,
]);
writeFileSync(
  join(out, 'build.json'),
  `${JSON.stringify({ skill: pkg.version, engine, pageBytes: size, packages: bundled.map((p) => `${p.name}@${p.version}`) }, null, 2)}\n`,
);
console.log(
  `Strukt Dashboards ${pkg.version} built in dist/dashboards (page.js ${Math.round(size / 1024)} KB)`,
);
