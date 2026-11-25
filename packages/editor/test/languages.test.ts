import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { editorFit, LANGUAGE_TIERS, languageList, languageMarkers } from '../src';

const w = (word: string, from = 'x') => ({ word, from });

describe('editorFit (ADR 0035)', () => {
  it('suggests Off when every language found has no editor tooling', () => {
    expect(editorFit([w('python', 'pyproject.toml'), w('pytest'), w('docker')])).toEqual({
      languages: [{ id: 'python', label: 'Python', tier: 'limited', from: 'pyproject.toml' }],
      suggestOff: true,
    });
    expect(editorFit([w('go'), w('rust')]).suggestOff).toBe(true);
  });

  it('keeps quiet when one language has tooling, or none is found', () => {
    expect(editorFit([w('python'), w('typescript')]).suggestOff).toBe(false);
    expect(editorFit([w('rust'), w('c')]).suggestOff).toBe(false);
    expect(editorFit([w('vitest'), w('docker')])).toEqual({ languages: [], suggestOff: false });
    expect(editorFit([])).toEqual({ languages: [], suggestOff: false });
  });

  it('lists each language once, with the first file that names it', () => {
    const fit = editorFit([w('java', 'pom.xml'), w('java', 'build.gradle'), w('php', 'composer.json')]);
    expect(fit.languages.map((l) => [l.id, l.from])).toEqual([
      ['java', 'pom.xml'],
      ['php', 'composer.json'],
    ]);
  });

  it('follows docs/testing/languages.md', () => {
    const tier = (id: string) => LANGUAGE_TIERS[id]!.tier;
    for (const id of ['javascript', 'typescript', 'react', 'nextjs']) expect(tier(id)).toBe('native');
    for (const id of ['svelte', 'java', 'php', 'c']) expect(tier(id)).toBe('setup');
    for (const id of ['python', 'go', 'rust', 'vue']) expect(tier(id)).toBe('limited');
  });

  it('says a list of languages in plain words', () => {
    expect(languageList([])).toBe('');
    expect(languageList(['Python'])).toBe('Python');
    expect(languageList(['Go', 'Rust'])).toBe('Go and Rust');
    expect(languageList(['Go', 'Python', 'Rust'])).toBe('Go, Python and Rust');
  });
});

describe('languageMarkers', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it('reads JavaScript and C from marker files at the root', () => {
    dir = mkdtempSync(join(tmpdir(), 'strukt-lang-'));
    expect(languageMarkers(dir)).toEqual([]);
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(dir, 'CMakeLists.txt'), '');
    expect(languageMarkers(dir)).toEqual([
      { word: 'javascript', from: 'package.json' },
      { word: 'c', from: 'CMakeLists.txt' },
    ]);
  });
});
