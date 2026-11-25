import { lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';

/**
 * The `strukt` command in your terminal: a link at ~/.local/bin/strukt to the launcher inside
 * the app (Contents/Resources/runtime/bin/strukt), which runs the bundled CLI with the app's own
 * Node. Made only after you confirm, in setup or Settings › Advanced.
 */

export type CliLinkState =
  /** The link is there and points at this app's launcher. */
  | 'linked'
  /** Nothing at ~/.local/bin/strukt. */
  | 'missing'
  /** A link to somewhere else (another copy of Strukt, an old build): linking replaces it. */
  | 'elsewhere'
  /** A file that is not a link: Strukt leaves it alone. */
  | 'blocked'
  /** A development build has no launcher to link to. */
  | 'unavailable'
  /** macOS runs the app from a temporary copy until it is moved to Applications: a link would break. */
  | 'translocated';

export interface CliLinkStatus {
  state: CliLinkState;
  /** Where the link goes, with ~ for your home folder. */
  path: string;
  /** What it points at now, when it is a link. */
  target: string | null;
  /** Whether ~/.local/bin is on the PATH your terminal gets. */
  onPath: boolean;
}

export interface CliLinkDeps {
  home: string;
  /** The launcher in the app bundle; undefined in a development build. */
  launcher: string | undefined;
  /** The PATH to check (your login shell's). */
  pathEnv: string;
}

const tilde = (home: string, p: string) => (p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
export const linkPathOf = (home: string) => path.join(home, '.local', 'bin', 'strukt');

export function cliLinkStatus(deps: CliLinkDeps): CliLinkStatus {
  const link = linkPathOf(deps.home);
  const onPath = deps.pathEnv
    .split(':')
    .map((p) => p.replace(/^~(?=\/)/, deps.home).replace(/\/+$/, ''))
    .includes(path.dirname(link));
  const base = { path: tilde(deps.home, link), onPath };
  let target: string | null = null;
  let isLink = false;
  let exists = false;
  try {
    const st = lstatSync(link);
    exists = true;
    isLink = st.isSymbolicLink();
    if (isLink) target = path.resolve(path.dirname(link), readlinkSync(link));
  } catch {
    // Nothing there.
  }
  if (exists && !isLink) return { ...base, state: 'blocked', target: null };
  if (!deps.launcher) return { ...base, state: 'unavailable', target };
  if (deps.launcher.includes('/AppTranslocation/')) return { ...base, state: 'translocated', target };
  if (!exists) return { ...base, state: 'missing', target: null };
  return { ...base, state: target === deps.launcher ? 'linked' : 'elsewhere', target };
}

/** Makes (or repoints) the link. Refuses a real file at that path. */
export function installCliLink(deps: CliLinkDeps): CliLinkStatus {
  const now = cliLinkStatus(deps);
  if (now.state === 'unavailable')
    throw new Error('Only the installed app can link the strukt command. In the repo, run pnpm strukt.');
  if (now.state === 'translocated')
    throw new Error('Move Strukt to your Applications folder and open it from there, then link again.');
  if (now.state === 'blocked')
    throw new Error(`${now.path} is a file, not a link. Move it away, then link again.`);
  if (now.state === 'linked') return now;
  const link = linkPathOf(deps.home);
  mkdirSync(path.dirname(link), { recursive: true, mode: 0o755 });
  if (now.state === 'elsewhere') rmSync(link, { force: true });
  symlinkSync(deps.launcher!, link);
  return cliLinkStatus(deps);
}

/** Removes the link, only when it points at this app. */
export function removeCliLink(deps: CliLinkDeps): CliLinkStatus {
  const now = cliLinkStatus(deps);
  if (now.state === 'linked') rmSync(linkPathOf(deps.home), { force: true });
  return cliLinkStatus(deps);
}
