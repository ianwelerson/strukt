import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const layers: Record<string, { dir: string; layer: number }> = JSON.parse(
  readFileSync(`${root}/tooling/layers.json`, 'utf8'),
);

describe.each(Object.entries(layers))('@strukt/%s', (name, { dir, layer }) => {
  const pkg = JSON.parse(readFileSync(`${root}/${dir}/package.json`, 'utf8'));

  it('is a private ESM package named after its folder', () => {
    expect(pkg.name).toBe(`@strukt/${name}`);
    expect(pkg.private).toBe(true);
    expect(pkg.type).toBe('module');
    // Packages with TypeScript sources need a tsconfig; asset-only packages (brand) don't.
    if (existsSync(`${root}/${dir}/src`)) expect(existsSync(`${root}/${dir}/tsconfig.json`)).toBe(true);
  });

  it('depends only on packages in lower layers', () => {
    const internal = Object.keys(pkg.dependencies ?? {}).filter((d) => d.startsWith('@strukt/'));
    for (const dep of internal) {
      const target = layers[dep.replace('@strukt/', '')];
      expect(target, `${dep} is not a known package`).toBeDefined();
      expect(
        target!.layer,
        `${name} (layer ${layer}) depends on ${dep} (layer ${target!.layer})`,
      ).toBeLessThan(layer);
    }
  });
});
