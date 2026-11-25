import {
  buildInfoOf,
  compareBuilds,
  describeBuild,
  type BuildInfo,
  type BuildMatch,
  type EngineStatus,
} from '@strukt/shared';
import { readFileSync } from 'node:fs';

/**
 * This app's build and release settings, from `Contents/Resources/runtime/package.json`, which
 * packaging writes (scripts/build-runtime.mjs). The window, the editor frames, the daemon, the
 * CLI and the dashboard in one app bundle all come from that build.
 */
export interface AppBuild extends BuildInfo {
  /** The build was signed (Developer ID): only then can it update itself (D19.2). */
  signed: boolean;
  /** Where the update feeds live (`https://downloads.strukt.app`), or null for none. */
  updateUrl: string | null;
  /** Packaged to update from a local test feed. Never in a release (check-build refuses it). */
  testFeed: boolean;
}

/** Reads the packaged app's build; a development run (no runtime) is `dev` with no updates. */
export function readAppBuild(file: string | undefined, fallbackVersion: string): AppBuild {
  let pkg: Record<string, unknown> = { version: fallbackVersion };
  if (file)
    try {
      pkg = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      // No runtime next to the app: treat it as a development run.
    }
  const strukt = (typeof pkg.strukt === 'object' && pkg.strukt !== null ? pkg.strukt : {}) as Record<
    string,
    unknown
  >;
  const url = typeof strukt.updateUrl === 'string' ? strukt.updateUrl : '';
  const signed = strukt.signed === true;
  // A local feed only in an unsigned build packaged for it (STRUKT_UPDATE_TEST_URL, ADR 0025).
  const testFeed = !signed && strukt.testFeed === true;
  const local = testFeed && /^http:\/\/127\.0\.0\.1:\d+$/.test(url);
  return {
    ...buildInfoOf(pkg),
    signed,
    testFeed,
    updateUrl: /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(url) || local ? url : null,
  };
}

/** What the running daemon says about itself (`health`). */
export interface DaemonHealth {
  version: string;
  build?: string | undefined;
  activeWork: boolean;
}

export type HandshakeOutcome =
  /** The daemon is this build, or one side runs from the sources. */
  | 'same'
  /** It was another build and was restarted as this one. */
  | 'restarted'
  /** Work is running: it restarts once that work is done. */
  | 'waiting'
  /** It is another build and stays so (this app can't start one, or a restart didn't help). */
  | 'mismatch'
  /** The engine isn't reachable. */
  | 'offline';

export interface HandshakeDeps {
  app: BuildInfo;
  health(): Promise<DaemonHealth | null>;
  /** The existing restart path (Settings › Advanced): a clean stop, then this app's daemon. */
  restart(): Promise<EngineStatus>;
  /** False when this build only connects to an engine it didn't start (no entry to start). */
  canRestart: boolean;
  /** Work is running: restart now, or once the work is done. */
  ask(match: BuildMatch, daemon: DaemonHealth): Promise<'now' | 'when-idle'>;
  log(message: string): void;
  /** Waits between checks while work runs (default 30 s). */
  wait?(ms: number): Promise<void>;
  /** Stops waiting (the app quits, or the engine was restarted another way). */
  cancelled?(): boolean;
  /** How often to look again while work runs. */
  pollMs?: number;
}

const settled = (app: BuildInfo, h: DaemonHealth | null) => {
  const match = h ? compareBuilds(app, h) : 'unknown';
  return match === 'same' || match === 'unknown';
};

/**
 * The version handshake (D19.2), run when the app connects: a daemon of another build (the app
 * updated while it kept running, or another copy of Strukt started it) is restarted as this
 * app's. Idle, that happens at once. With work running the app asks first; the restart path
 * stops running turns and pauses working spaces cleanly, and "when it's done" waits for the
 * work to finish instead.
 */
export async function reconcileEngine(deps: HandshakeDeps): Promise<HandshakeOutcome> {
  const first = await deps.health().catch(() => null);
  if (!first) return 'offline';
  const match = compareBuilds(deps.app, first);
  if (match === 'same' || match === 'unknown') return 'same';
  const what = `The engine runs ${describeBuild(first)}; this app is ${describeBuild(deps.app)}.`;
  if (!deps.canRestart) {
    deps.log(`${what} This build can't restart it. Restart it where it runs.`);
    return 'mismatch';
  }
  const restart = async (): Promise<HandshakeOutcome> => {
    deps.log(`${what} Restarting it.`);
    const status = await deps.restart().catch(() => 'offline' as const);
    if (status !== 'connected') return 'offline';
    const after = await deps.health().catch(() => null);
    if (settled(deps.app, after)) return 'restarted';
    deps.log(`The engine is still ${describeBuild(after ?? {})} after a restart; leaving it.`);
    return 'mismatch';
  };
  if (!first.activeWork) return restart();
  if ((await deps.ask(match, first)) === 'now') return restart();

  deps.log(`${what} Work is running; restarting it once that is done.`);
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref()));
  for (;;) {
    await wait(deps.pollMs ?? 30_000);
    if (deps.cancelled?.()) return 'waiting';
    const now = await deps.health().catch(() => null);
    if (!now) return 'offline';
    if (settled(deps.app, now)) return 'same';
    if (!now.activeWork) return restart();
  }
}

/** The question asked when work is running, as a native dialog's options. */
export function handshakeQuestion(app: BuildInfo, daemon: DaemonHealth, match: BuildMatch) {
  const which = match === 'older' ? 'an older' : match === 'newer' ? 'a newer' : 'another';
  return {
    type: 'question' as const,
    message: `The engine is ${which} version of Strukt`,
    detail: `Strukt ${describeBuild(app)} is open, and the engine still runs ${describeBuild(daemon)} with work in progress. Restart it now (running turns stop and working spaces pause until you resume them), or let Strukt restart it once the work is done.`,
    buttons: ['Restart when work is done', 'Restart now'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}
