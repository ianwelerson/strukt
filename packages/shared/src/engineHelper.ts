/**
 * The engine helper: the separate program a packaged app runs the engine (daemon), the `strukt`
 * command and the terminal dashboard with, so the app binary itself never has to run scripts
 * and can ship with Electron's RunAsNode fuse off (ADR 0024). It is a Node runtime in its own
 * bundle, with its own name and bundle id, inside the app:
 *
 *   Strukt.app/Contents/Frameworks/Strukt Engine.app/Contents/MacOS/Strukt Engine
 *
 * A packaged app without it (a build made with STRUKT_ENGINE_HELPER=off) keeps the fuse on and
 * runs the engine as the app binary in Node mode, as before.
 */
import { join } from 'node:path';

export const ENGINE_HELPER_NAME = 'Strukt Engine';
export const ENGINE_HELPER_BUNDLE_ID = 'dev.strukt.app.engine';
/** The main app's executable, next to which the helper's bundle sits. */
export const APP_EXECUTABLE_NAME = 'Strukt';

/** The helper's bundle, from the app bundle's `Contents` folder. */
export const engineHelperBundle = (contents: string) =>
  join(contents, 'Frameworks', `${ENGINE_HELPER_NAME}.app`);

/** The helper's executable, from the app bundle's `Contents` folder. */
export const engineHelperBinary = (contents: string) =>
  join(engineHelperBundle(contents), 'Contents', 'MacOS', ENGINE_HELPER_NAME);

/** The helper's executable, from a packaged app's `process.resourcesPath` (`Contents/Resources`). */
export const engineHelperFromResources = (resourcesPath: string) =>
  engineHelperBinary(join(resourcesPath, '..'));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HELPER_PATH = new RegExp(
  `^(.*\\.app)/Contents/Frameworks/${escape(ENGINE_HELPER_NAME)}\\.app/Contents/MacOS/${escape(ENGINE_HELPER_NAME)}$`,
);

/**
 * The main app's executable when `execPath` is the engine helper inside an app bundle, else
 * undefined. Read from the path only: the helper sits at a fixed place in the app.
 */
export function appOfEngineHelper(execPath: string): string | undefined {
  const app = HELPER_PATH.exec(execPath)?.[1];
  return app ? join(app, 'Contents', 'MacOS', APP_EXECUTABLE_NAME) : undefined;
}

/** Whether `execPath` is the engine helper inside an app bundle. */
export const isEngineHelper = (execPath: string) => HELPER_PATH.test(execPath);
