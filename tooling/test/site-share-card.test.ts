import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const site = join(import.meta.dirname, '../../apps/site');

describe("the site's share card", () => {
  it('is a 1200×630 PNG', () => {
    const png = readFileSync(join(site, 'public/og.png'));
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    // The IHDR chunk holds the width and height right after the 8-byte signature and its header.
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });

  it('is named in the page head for link previews, with its size and a description', () => {
    // Every page's head comes from the shared layout.
    const page = readFileSync(join(site, 'src/layouts/Site.astro'), 'utf8');
    for (const tag of [
      '<meta property="og:image" content={ogImage} />',
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      '<meta property="og:image:alt" content={ogAlt} />',
      '<meta name="twitter:card" content="summary_large_image" />',
      '<meta name="twitter:image" content={ogImage} />',
    ])
      expect(page).toContain(tag);
  });

  it('can be drawn again from the script', () => {
    const pkg = JSON.parse(readFileSync(join(site, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.og).toBe('node scripts/og.mjs');
    expect(readFileSync(join(site, 'scripts/og.mjs'), 'utf8')).toContain("'public', 'og.png'");
  });
});
