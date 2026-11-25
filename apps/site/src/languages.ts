/**
 * The languages the website lists, from the evidence table in docs/testing/languages.md and
 * nothing else. tooling/test/languages.test.ts reads that table and fails when these drift from it.
 */

/** Native in the table: they work with nothing to install. */
export const BUILT_IN = ['TypeScript', 'JavaScript', 'React', 'Next.js', 'HTML', 'CSS', 'JSON', 'Markdown'];

/** Highlighted with nothing installed. More needs their Open VSX extension. */
export const HIGHLIGHTED = ['Python', 'Java', 'Go', 'Rust', 'PHP', 'C/C++'];

/** Proven in the table's runs with their Open VSX extension: completion and errors marked. */
export const WITH_EXTENSION: readonly { name: string; using?: string }[] = [
  { name: 'Svelte' },
  { name: 'Java' },
  { name: 'C', using: 'clangd' },
  { name: 'PHP', using: 'Intelephense' },
];

/** Their extension installed, but the table doesn't show it working yet. */
export const NOT_PROVEN = ['Python', 'Go', 'Rust', 'Vue'];

/** Joins names for a sentence: "A, B and C". */
export const joinNames = (names: readonly string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

export const LANGUAGE_GROUPS: readonly { h: string; p: string }[] = [
  {
    h: 'Built in',
    p: `${joinNames(BUILT_IN)} work with nothing to install. Next.js types load once the project’s dependencies are installed.`,
  },
  {
    h: 'Highlighted, more with an extension',
    p: `${joinNames(HIGHLIGHTED)} are highlighted with nothing to install. Add a language’s extension from Open VSX for completion and errors.`,
  },
  {
    h: 'Tested with their extension',
    p: `${joinNames(WITH_EXTENSION.map((l) => (l.using ? `${l.name} with ${l.using}` : l.name)))} complete code and mark errors. ${joinNames(NOT_PROVEN)} aren’t proven yet.`,
  },
  {
    h: 'Claude works in any language',
    p: 'The agent reads and edits your files, so it works on any language, even one the editor has no tooling for.',
  },
];
