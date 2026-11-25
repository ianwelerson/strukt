/**
 * The editor server tarball each app ships: only its own Mac type's. `pnpm install` fetches this
 * Mac's into packages/editor/editor-server, and building the other Mac type fetches that one too,
 * so the folder can hold both. Packaging copies the one for the arch it builds into a folder of
 * its own, which the app gets as Contents/Resources/editor-server.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

/** `vscodium-reh-darwin-x64-1.143.17232.tar.gz` is for x64. */
export const tarballArch = (name: string): string | null =>
  /^vscodium-reh-darwin-(arm64|x64)-.+\.tar\.gz$/.exec(name)?.[1] ?? null;

/**
 * Empties `to`, then copies the tarballs in `from` that are for `arch` (both for `universal`).
 * Returns the names it copied. An empty result is fine for a test build (STRUKT_E2E=1), which
 * may go without: a release build checks the tarball is there first.
 */
export function stageEditorServer({ from, to, arch }: { from: string; to: string; arch: string }): string[] {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  if (!existsSync(from)) return [];
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    const of = tarballArch(name);
    if (of === null || (arch !== 'universal' && of !== arch)) continue;
    copyFileSync(path.join(from, name), path.join(to, name));
    copied.push(name);
  }
  return copied;
}
