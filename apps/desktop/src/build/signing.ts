/**
 * Signing and notarization for packaged builds (D19.1). Both turn on from the environment alone,
 * so CI builds unsigned test builds until the Developer ID certificate and the notarization
 * credentials are added as secrets, and signed, notarized builds after, with no other change.
 *
 *   APPLE_SIGNING_IDENTITY   "Developer ID Application: Name (TEAMID)", in the keychain
 *   APPLE_KEYCHAIN           the keychain that holds it (CI imports it into a temporary one)
 *   Notarization, one of:
 *     APPLE_API_KEY (path to the .p8), APPLE_API_KEY_ID, APPLE_API_ISSUER
 *     APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID
 *
 * This module only reads the environment and files; the Forge config passes its result on.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { ENGINE_HELPER_NAME } from './engineHelper';

type Env = Readonly<Record<string, string | undefined>>;

export type NotarizeCredentials =
  | { appleApiKey: string; appleApiKeyId: string; appleApiIssuer: string }
  | { appleId: string; appleIdPassword: string; teamId: string };

export interface SigningPlan {
  /** The identity to sign with, or null for an unsigned test build. */
  identity: string | null;
  keychain: string | null;
  /** Notarization credentials, or null to skip it (always null when not signing). */
  notarize: NotarizeCredentials | null;
  /** What the build output says about it, one line each. */
  notes: string[];
}

const set = (env: Env, key: string): string | undefined => {
  const v = env[key]?.trim();
  return v ? v : undefined;
};

/** Reads what to do from the environment. Never throws; a half-set group is named in `notes`. */
export function signingPlan(env: Env = process.env): SigningPlan {
  const identity = set(env, 'APPLE_SIGNING_IDENTITY') ?? null;
  const keychain = set(env, 'APPLE_KEYCHAIN') ?? null;
  const apiKey = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'] as const;
  const appleId = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'] as const;
  const complete = (keys: readonly string[]) => keys.every((k) => set(env, k));
  const partial = (keys: readonly string[]) => keys.some((k) => set(env, k)) && !complete(keys);
  const notes: string[] = [];

  if (!identity) {
    notes.push(
      'Signing: off. This is an unsigned test build: macOS asks testers to allow it once in System Settings › Privacy & Security, and updates stay off. Set APPLE_SIGNING_IDENTITY to sign.',
    );
    return { identity: null, keychain: null, notarize: null, notes };
  }
  if (!identity.startsWith('Developer ID Application:'))
    notes.push(
      `Signing: "${identity}" is not a Developer ID Application identity; Gatekeeper won't accept it.`,
    );
  notes.push(`Signing: on, as ${identity}${keychain ? ` from ${keychain}` : ''}, with the hardened runtime.`);

  let notarize: NotarizeCredentials | null = null;
  if (complete(apiKey))
    notarize = {
      appleApiKey: set(env, 'APPLE_API_KEY')!,
      appleApiKeyId: set(env, 'APPLE_API_KEY_ID')!,
      appleApiIssuer: set(env, 'APPLE_API_ISSUER')!,
    };
  else if (complete(appleId))
    notarize = {
      appleId: set(env, 'APPLE_ID')!,
      appleIdPassword: set(env, 'APPLE_APP_SPECIFIC_PASSWORD')!,
      teamId: set(env, 'APPLE_TEAM_ID')!,
    };
  for (const group of [apiKey, appleId])
    if (partial(group)) notes.push(`Notarization: ${group.filter((k) => !set(env, k)).join(', ')} missing.`);
  notes.push(
    notarize
      ? `Notarization: on (${'appleApiKey' in notarize ? 'App Store Connect API key' : 'Apple ID'}); the app is stapled.`
      : 'Notarization: off. A signed build that is not notarized still needs testers to allow it once.',
  );
  return { identity, keychain, notarize, notes };
}

const MACH_O_MAGIC = new Set([
  0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe,
  // Universal binaries (and Java class files, which Strukt doesn't ship).
  0xcafebabe, 0xbebafeca,
]);

/** Whether `file` is Mach-O code (an executable, a dylib, a .node addon) by its first bytes. */
export function isMachO(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const head = Buffer.alloc(4);
    if (readSync(fd, head, 0, 4, 0) < 4) return false;
    return MACH_O_MAGIC.has(head.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** `codesign -dvv` output for a file: who signed it and with which flags. */
export type ReadSignature = (file: string) => string;
const readSignature: ReadSignature = (file) => {
  try {
    // codesign writes its description to stderr.
    return execFileSync('codesign', ['-dvv', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    return String((error as { stderr?: unknown }).stderr ?? '');
  }
};

/**
 * Whether a binary already carries a Developer ID signature with the hardened runtime and a
 * secure timestamp, as a third party's notarized tool does (the Agent SDK's `claude`). Those
 * are kept as their maker signed them, with their own entitlements.
 */
export function signedByDeveloper(file: string, read: ReadSignature = readSignature): boolean {
  const out = read(file);
  return (
    /^Authority=Developer ID Application: /m.test(out) &&
    /^CodeDirectory .*flags=0x[0-9a-f]*\(.*runtime.*\)/m.test(out) &&
    /^Timestamp=/m.test(out)
  );
}

/**
 * Which files under the app's Resources the signer skips. Everything Strukt adds there (the
 * runtime, the editor frame, the editor server tarball) is data except its Mach-O files: the
 * native addon, better-sqlite3 and tree-sitter's addons and the Agent SDK's binary. Data stays
 * sealed by the app's signature; Mach-O files are signed, unless a third party's Developer ID
 * signature is already on them. Electron's own frameworks and helpers are always signed.
 */
export function skipWhenSigning(
  file: string,
  deps: { machO?: (file: string) => boolean; developerSigned?: (file: string) => boolean } = {},
): boolean {
  const resources = `${path.sep}Contents${path.sep}Resources${path.sep}`;
  if (!file.includes(resources)) return false;
  if (!(deps.machO ?? isMachO)(file)) return true;
  return (deps.developerSigned ?? signedByDeveloper)(file);
}

/**
 * The app bundle and its main binary get Strukt's own, smaller entitlements (JIT only; the
 * signer's default adds camera, microphone, location and more, which Strukt doesn't use). The
 * window's helpers keep the signer's defaults for their kind.
 */
export function usesAppEntitlements(file: string): boolean {
  const parts = file.split('/');
  const firstApp = parts.findIndex((p) => p.endsWith('.app'));
  if (firstApp < 0) return false;
  const inner = parts.slice(firstApp + 1);
  return inner.length === 0 || (inner.length === 3 && inner[0] === 'Contents' && inner[1] === 'MacOS');
}

/**
 * The engine helper (`Contents/Frameworks/Strukt Engine.app`, ADR 0024) and its binary get the
 * engine's own entitlements: JIT for V8 and nothing else. Its native addons are signed with the
 * same Team ID, so library validation stays on.
 */
export function usesEngineEntitlements(file: string): boolean {
  const helper = `/Contents/Frameworks/${ENGINE_HELPER_NAME}.app`;
  const at = file.indexOf(helper);
  if (at < 0) return false;
  const rest = file.slice(at + helper.length);
  return rest === '' || rest === `/Contents/MacOS/${ENGINE_HELPER_NAME}`;
}
