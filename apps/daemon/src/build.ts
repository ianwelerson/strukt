import { buildInfoOf, type BuildInfo } from '@strukt/shared';
import { readFileSync } from 'node:fs';

/**
 * This daemon's build (D19.2): the version and commit in `../package.json`. In a packaged app
 * that is `runtime/package.json`, written at packaging with the commit; from the sources it is
 * the daemon package's own, which has no commit (`dev`).
 */
export const DAEMON_BUILD_INFO: BuildInfo = buildInfoOf(
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')),
);
export const DAEMON_VERSION: string = DAEMON_BUILD_INFO.version;
export const DAEMON_BUILD: string = DAEMON_BUILD_INFO.build;
