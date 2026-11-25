import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isMachO, signedByDeveloper, signingPlan, skipWhenSigning, usesAppEntitlements } from './signing';

describe('signing plan', () => {
  it('builds unsigned without an identity, and says so', () => {
    const plan = signingPlan({ APPLE_ID: 'me@example.com' });
    expect(plan).toMatchObject({ identity: null, notarize: null });
    expect(plan.notes.join('\n')).toMatch(/Signing: off\. This is an unsigned test build/);
  });

  it('signs with the identity and notarizes with an API key or an Apple ID', () => {
    const identity = 'Developer ID Application: Example Maker (ABCDE12345)';
    const api = signingPlan({
      APPLE_SIGNING_IDENTITY: identity,
      APPLE_KEYCHAIN: '/tmp/build.keychain-db',
      APPLE_API_KEY: '/tmp/key.p8',
      APPLE_API_KEY_ID: 'KEYID',
      APPLE_API_ISSUER: 'issuer-uuid',
    });
    expect(api.identity).toBe(identity);
    expect(api.keychain).toBe('/tmp/build.keychain-db');
    expect(api.notarize).toEqual({
      appleApiKey: '/tmp/key.p8',
      appleApiKeyId: 'KEYID',
      appleApiIssuer: 'issuer-uuid',
    });
    expect(api.notes.join('\n')).toMatch(/Notarization: on \(App Store Connect API key\)/);

    const id = signingPlan({
      APPLE_SIGNING_IDENTITY: identity,
      APPLE_ID: 'me@example.com',
      APPLE_APP_SPECIFIC_PASSWORD: 'abcd-efgh-ijkl-mnop',
      APPLE_TEAM_ID: 'ABCDE12345',
    });
    expect(id.notarize).toEqual({
      appleId: 'me@example.com',
      appleIdPassword: 'abcd-efgh-ijkl-mnop',
      teamId: 'ABCDE12345',
    });
  });

  it('signs without notarizing when credentials are missing, and names what is missing', () => {
    const plan = signingPlan({
      APPLE_SIGNING_IDENTITY: 'Developer ID Application: Example Maker (ABCDE12345)',
      APPLE_ID: 'me@example.com',
      APPLE_TEAM_ID: '  ',
    });
    expect(plan.notarize).toBeNull();
    const notes = plan.notes.join('\n');
    expect(notes).toMatch(/APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID missing/);
    expect(notes).toMatch(/Notarization: off/);
    expect(notes).not.toContain('me@example.com');
  });

  it("warns about an identity Gatekeeper won't accept", () => {
    expect(signingPlan({ APPLE_SIGNING_IDENTITY: 'Apple Development: Me' }).notes[0]).toMatch(
      /not a Developer ID Application identity/,
    );
  });
});

describe('what gets signed', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'strukt-sign-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const res = path.join(dir, 'Strukt.app', 'Contents', 'Resources');

  it('tells Mach-O code from data by its first bytes', () => {
    const macho = path.join(dir, 'addon.node');
    writeFileSync(macho, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]));
    const fat = path.join(dir, 'fat');
    writeFileSync(fat, Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]));
    const elf = path.join(dir, 'linux.node');
    writeFileSync(elf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]));
    const text = path.join(dir, 'strukt');
    writeFileSync(text, '#!/bin/sh\n');
    expect(isMachO(macho)).toBe(true);
    expect(isMachO(fat)).toBe(true);
    expect(isMachO(elf)).toBe(false);
    expect(isMachO(text)).toBe(false);
    expect(isMachO(path.join(dir, 'missing'))).toBe(false);
  });

  it('signs Mach-O files in Resources, skips data and binaries a maker already signed', () => {
    const machO = (f: string) => f.endsWith('.node') || f.endsWith('/claude');
    const developerSigned = (f: string) => f.endsWith('/claude');
    const deps = { machO, developerSigned };
    expect(skipWhenSigning(`${res}/runtime/build/Release/strukt_native.node`, deps)).toBe(false);
    expect(skipWhenSigning(`${res}/runtime/node_modules/@anthropic-ai/x/claude`, deps)).toBe(true);
    expect(skipWhenSigning(`${res}/editor-server/vscodium-reh.tar.gz`, deps)).toBe(true);
    expect(skipWhenSigning(`${res}/app.asar`, deps)).toBe(true);
    // Electron's own code is always signed.
    expect(skipWhenSigning(`${dir}/Strukt.app/Contents/Frameworks/Electron Framework.framework`, deps)).toBe(
      false,
    );
    expect(skipWhenSigning(`${dir}/Strukt.app/Contents/MacOS/Strukt`, deps)).toBe(false);
  });

  it('recognizes a third-party Developer ID signature with the hardened runtime', () => {
    const notarized = [
      'Identifier=com.example.tool',
      'CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7 location=embedded',
      'Authority=Developer ID Application: Example Maker (ABCDE12345)',
      'Timestamp=Nov 3, 2026 at 1:09:48 PM',
    ].join('\n');
    expect(signedByDeveloper('x', () => notarized)).toBe(true);
    expect(signedByDeveloper('x', () => notarized.replace('(runtime)', '(none)'))).toBe(false);
    expect(signedByDeveloper('x', () => notarized.replace(/^Timestamp.*$/m, ''))).toBe(false);
    expect(signedByDeveloper('x', () => 'code object is not signed at all')).toBe(false);
    expect(
      signedByDeveloper(
        'x',
        () => 'Signature=adhoc\nCodeDirectory v=20400 size=1 flags=0x20002(adhoc,linker-signed) hashes=1',
      ),
    ).toBe(false);
  });

  it("gives Strukt's entitlements to the app and its main binary only", () => {
    expect(usesAppEntitlements('/out/Strukt.app')).toBe(true);
    expect(usesAppEntitlements('/out/Strukt.app/Contents/MacOS/Strukt')).toBe(true);
    expect(usesAppEntitlements('/out/Strukt.app/Contents/Frameworks/Strukt Helper (Renderer).app')).toBe(
      false,
    );
    expect(
      usesAppEntitlements(
        '/out/Strukt.app/Contents/Frameworks/Strukt Helper.app/Contents/MacOS/Strukt Helper',
      ),
    ).toBe(false);
    expect(usesAppEntitlements('/out/Strukt.app/Contents/Resources/runtime/build/Release/x.node')).toBe(
      false,
    );
  });
});
