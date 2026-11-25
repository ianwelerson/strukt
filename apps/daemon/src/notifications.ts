/**
 * macOS notifications from the daemon while the app is closed (ADR 0018).
 *
 * The app shows every `notification.sent` itself while it is connected, so this provider posts
 * only when no app is subscribed. Inside a packaged app the daemon runs as the engine helper
 * (ADR 0024), or as the app's own binary in a build without it, and posts through the app binary
 * (`--strukt-notify`): the notification carries Strukt's name and icon, and clicking it, on the
 * banner or in Notification Center, opens Strukt on its route (ADR 0023). Elsewhere (`pnpm dev`, a
 * daemon run by hand) it falls back to
 * `osascript`, which macOS shows as Script Editor's and opens Script Editor when clicked.
 */
import { spawn } from 'node:child_process';
import type { Notification, NotificationProvider, ProviderManifest } from '@strukt/providers';
import { appOfEngineHelper, encodeNotifyArg } from '@strukt/shared';

/** Runs a command and forgets it; resolves once it started (or failed to). */
export type NotifyRunner = (command: string, args: string[], env: NodeJS.ProcessEnv) => Promise<void>;

export const runDetached: NotifyRunner = (command, args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });

/**
 * The app binary a packaged daemon posts through: the app next to the engine helper it runs as,
 * or the app binary itself in Node mode. Undefined from the sources (`pnpm dev`) or plain Node.
 */
export function appBinary(
  execPath = process.execPath,
  versions: NodeJS.ProcessVersions = process.versions,
): string | undefined {
  const helped = appOfEngineHelper(execPath);
  if (helped) return helped;
  return versions.electron && /\.app\/Contents\/MacOS\/[^/]+$/.test(execPath) ? execPath : undefined;
}

/** AppleScript that reads the title and text from its arguments, so nothing is ever quoted into it. */
export const OSASCRIPT = [
  'on run argv',
  'if (count of argv) > 1 then',
  'display notification (item 2 of argv) with title (item 1 of argv)',
  'else',
  'display notification "" with title (item 1 of argv)',
  'end if',
  'end run',
].join('\n');

export const MAC_NOTIFICATIONS_MANIFEST: ProviderManifest<'notifications'> = {
  kind: 'notifications',
  id: 'macos',
  displayName: 'macOS notifications',
  description: 'Notifications while the Strukt window is closed',
  auth: 'none',
  tested: true,
};

export function createMacNotifications(deps: {
  /** True while an app is connected and showing notifications itself. */
  appConnected: () => boolean;
  run?: NotifyRunner;
  /** The app binary to post through; undefined uses osascript. */
  app?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}): NotificationProvider {
  const run = deps.run ?? runDetached;
  const platform = deps.platform ?? process.platform;
  return {
    id: MAC_NOTIFICATIONS_MANIFEST.id,
    displayName: MAC_NOTIFICATIONS_MANIFEST.displayName,
    async notify(n: Notification) {
      if (platform !== 'darwin' || deps.appConnected()) return;
      const env = { ...(deps.env ?? process.env) };
      if (deps.app) {
        // The app's binary as an app again, not as Node: it shows the notification and quits.
        delete env.ELECTRON_RUN_AS_NODE;
        return run(deps.app, [encodeNotifyArg(n)], env);
      }
      return run('osascript', ['-e', OSASCRIPT, n.title, ...(n.body ? [n.body] : [])], env);
    },
  };
}
