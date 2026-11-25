/**
 * Where it stands in the side panel (checked in a browser; jsdom has no layout): its three
 * columns stack once the card is narrow, so "Not known yet" never breaks a word onto a line.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, '../src/review/Review.module.css'), 'utf8');

describe('Where it stands layout', () => {
  it('stacks by the card’s width, not only the window’s', () => {
    expect(css).toMatch(/\.stripBox \{[^}]*container-type: inline-size/);
    expect(css).toMatch(/@container \(max-width: 440px\) \{\s*\.strip \{\s*grid-template-columns: 1fr;/);
  });
});
