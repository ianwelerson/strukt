/**
 * How well the editor fits a project's languages (ADR 0035), from docs/testing/languages.md:
 * what each language got in our runs. Auto mode reads it to suggest turning the editor off when
 * none of a project's languages has editor tooling. It never turns the editor off by itself.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * `native`: full tooling with nothing to install. `setup`: works once its Open VSX extension
 * (and sometimes a toolchain) is in. `limited`: highlighting or words only in our runs.
 */
export type EditorTier = 'native' | 'setup' | 'limited';

/** One language a project uses, how the editor handles it and the file that says so. */
export interface LanguageFit {
  id: string;
  label: string;
  tier: EditorTier;
  from: string;
}

/** What the editor does for a project's languages, and whether Auto suggests turning it off. */
export interface EditorFit {
  languages: LanguageFit[];
  /** Every language found is `limited`: the editor adds little over the AI and the Changes view. */
  suggestOff: boolean;
}

/**
 * Stack words (the skills detection's, plus `javascript` and `c` below) that name a language,
 * with the tier languages.md gives it. Words for a framework count as its language.
 */
export const LANGUAGE_TIERS: Readonly<Record<string, { label: string; tier: EditorTier }>> = {
  javascript: { label: 'JavaScript', tier: 'native' },
  typescript: { label: 'TypeScript', tier: 'native' },
  react: { label: 'React', tier: 'native' },
  nextjs: { label: 'Next.js', tier: 'native' },
  svelte: { label: 'Svelte', tier: 'setup' },
  vue: { label: 'Vue', tier: 'limited' },
  python: { label: 'Python', tier: 'limited' },
  java: { label: 'Java', tier: 'setup' },
  go: { label: 'Go', tier: 'limited' },
  rust: { label: 'Rust', tier: 'limited' },
  php: { label: 'PHP', tier: 'setup' },
  c: { label: 'C and C++', tier: 'setup' },
};

/** Files at a project's root that say it is JavaScript or C, which the skills detection doesn't name. */
const MARKERS: [string, string][] = [
  ['package.json', 'javascript'],
  ['jsconfig.json', 'javascript'],
  ['CMakeLists.txt', 'c'],
  ['meson.build', 'c'],
  ['compile_commands.json', 'c'],
  ['.clangd', 'c'],
];

/** Language words read from marker files at a project's root, each with its file. */
export function languageMarkers(root: string): { word: string; from: string }[] {
  return MARKERS.filter(([file]) => existsSync(path.join(root, file))).map(([from, word]) => ({
    word,
    from,
  }));
}

/** The languages in a project's stack signals, each once, and whether Auto suggests Off. */
export function editorFit(signals: readonly { word: string; from: string }[]): EditorFit {
  const seen = new Map<string, LanguageFit>();
  for (const { word, from } of signals) {
    const known = LANGUAGE_TIERS[word];
    if (known && !seen.has(word)) seen.set(word, { id: word, ...known, from });
  }
  const languages = [...seen.values()];
  return {
    languages,
    suggestOff: languages.length > 0 && languages.every((l) => l.tier === 'limited'),
  };
}

/** "Python", "Python and Rust", "Go, Python and Rust". */
export function languageList(labels: readonly string[]): string {
  if (labels.length < 2) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}
