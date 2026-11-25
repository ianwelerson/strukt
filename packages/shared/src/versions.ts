/**
 * Which build each part of Strukt is (D19.2). The app, the daemon, the CLI and the dashboard ship
 * together in one app bundle, but the daemon keeps running across app updates, so a newer app
 * can meet an older daemon (or the other way round). Each part reports its build and the app
 * compares them when it connects.
 */
export interface BuildInfo {
  /** The release version (`0.4.0`, `0.4.0-test.12`). */
  version: string;
  /**
   * The commit the build was made from (12 hex characters), or `dev` for the sources run from
   * the repo, where there is no single build to compare.
   */
  build: string;
}

export const DEV_BUILD = 'dev';

/** A build another part reported; older daemons report no build. */
export interface ReportedBuild {
  version?: string | undefined;
  build?: string | undefined;
}

/**
 * How a running daemon compares with this build. `same`: nothing to do. `older` and `newer`: the
 * versions differ. `different`: the same version from another commit (a rebuilt test build).
 * `unknown`: one side runs from the sources, so the builds can't be compared.
 */
export type BuildMatch = 'same' | 'older' | 'newer' | 'different' | 'unknown';

/** Compares the daemon's build with ours (the app's or the CLI's). */
export function compareBuilds(ours: BuildInfo, daemon: ReportedBuild): BuildMatch {
  const theirBuild = daemon.build ?? DEV_BUILD;
  if (ours.build === DEV_BUILD || theirBuild === DEV_BUILD) return 'unknown';
  const order = compareVersions(daemon.version ?? '0.0.0', ours.version);
  if (order < 0) return 'older';
  if (order > 0) return 'newer';
  return theirBuild === ours.build ? 'same' : 'different';
}

/** `0.4.0 (3f2a9c1d0b7e)`, or `0.4.0 (from source)`. */
export function describeBuild(info: ReportedBuild): string {
  const build = info.build ?? DEV_BUILD;
  return `${info.version ?? 'unknown'} (${build === DEV_BUILD ? 'from source' : build.slice(0, 12)})`;
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Orders two versions the semver way: negative when `a` is older. A pre-release sorts before
 * its release (`0.4.0-test.2` < `0.4.0`); text that isn't a version sorts first.
 */
export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a.trim());
  const pb = SEMVER.exec(b.trim());
  if (!pa || !pb) return pa ? 1 : pb ? -1 : a.localeCompare(b);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return Math.sign(d);
  }
  const [ra, rb] = [pa[4], pb[4]];
  if (ra === rb) return 0;
  if (ra === undefined) return 1;
  if (rb === undefined) return -1;
  const xa = ra.split('.');
  const xb = rb.split('.');
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    const [ia, ib] = [xa[i], xb[i]];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const [na, nb] = [/^\d+$/.test(ia) ? Number(ia) : NaN, /^\d+$/.test(ib) ? Number(ib) : NaN];
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return Math.sign(na - nb);
    } else if (ia !== ib) {
      if (!Number.isNaN(na)) return -1;
      if (!Number.isNaN(nb)) return 1;
      return ia < ib ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Reads the build of a part from its package.json-like file: the bundled runtime's
 * `runtime/package.json` (written at packaging with `build`), or a workspace package's, which
 * has no build (`dev`).
 */
export function buildInfoOf(pkg: unknown): BuildInfo {
  const p = (typeof pkg === 'object' && pkg !== null ? pkg : {}) as Record<string, unknown>;
  const version = typeof p.version === 'string' ? p.version : '0.0.0';
  const build = typeof p.build === 'string' && /^[0-9a-f]{7,40}$/.test(p.build) ? p.build : DEV_BUILD;
  return { version, build };
}
