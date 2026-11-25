import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const script = readFileSync(path.join(import.meta.dirname, '../public/standalone.js'), 'utf8');
const html = readFileSync(path.join(import.meta.dirname, '../index.html'), 'utf8');

/** Runs public/standalone.js against a window whose media queries never match. */
function load() {
  const fake = (media: string) =>
    ({ media, matches: false, addEventListener: () => undefined }) as unknown as MediaQueryList;
  const win = { matchMedia: fake } as unknown as Window;
  new Function('window', script)(win);
  return win.matchMedia;
}

describe('standalone.js', () => {
  it('answers the workbench as an installed app, so ⌘⌥→ and ⌘1 stay bound', () => {
    const list = load()('(display-mode: standalone) or (display-mode: window-controls-overlay)');
    expect(list.matches).toBe(true);
    expect(list.media).toContain('standalone');
    expect(() => list.addEventListener('change', () => undefined)).not.toThrow();
  });

  it('leaves every other query alone', () => {
    const matchMedia = load();
    expect(matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(false);
    expect(matchMedia('(display-mode: fullscreen)').matches).toBe(false);
  });

  it('runs before the workbench modules', () => {
    expect(html.indexOf('src="./standalone.js"')).toBeGreaterThan(-1);
    expect(html.indexOf('src="./standalone.js"')).toBeLessThan(html.indexOf('type="module"'));
  });
});
