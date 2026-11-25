import { mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cliLinkStatus, installCliLink, linkPathOf, removeCliLink } from './cliLink';

const homes: string[] = [];
const LAUNCHER = '/Applications/Strukt.app/Contents/Resources/runtime/bin/strukt';
function setup(launcher: string | null = LAUNCHER) {
  const home = mkdtempSync(path.join(tmpdir(), 'strukt-link-'));
  homes.push(home);
  return { home, launcher: launcher ?? undefined, pathEnv: '/usr/bin:/bin' };
}
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

describe('the strukt command link', () => {
  it('links ~/.local/bin/strukt to the launcher in the app, making the folder', () => {
    const deps = setup();
    expect(cliLinkStatus(deps)).toEqual({
      state: 'missing',
      path: '~/.local/bin/strukt',
      target: null,
      onPath: false,
    });
    const after = installCliLink(deps);
    expect(after.state).toBe('linked');
    expect(readlinkSync(linkPathOf(deps.home))).toBe(deps.launcher);
    // Linking again changes nothing.
    expect(installCliLink(deps).state).toBe('linked');
  });

  it('says whether ~/.local/bin is on your PATH', () => {
    const deps = setup();
    expect(cliLinkStatus({ ...deps, pathEnv: `/usr/bin:${deps.home}/.local/bin/` }).onPath).toBe(true);
    expect(cliLinkStatus({ ...deps, pathEnv: '/usr/bin:~/.local/bin' }).onPath).toBe(true);
  });

  it('repoints a link to another copy, but never replaces a real file', () => {
    const deps = setup();
    mkdirSync(path.dirname(linkPathOf(deps.home)), { recursive: true });
    symlinkSync('/old/Strukt.app/Contents/Resources/runtime/bin/strukt', linkPathOf(deps.home));
    expect(cliLinkStatus(deps)).toMatchObject({
      state: 'elsewhere',
      target: '/old/Strukt.app/Contents/Resources/runtime/bin/strukt',
    });
    expect(installCliLink(deps).state).toBe('linked');

    rmSync(linkPathOf(deps.home));
    writeFileSync(linkPathOf(deps.home), '#!/bin/sh\n');
    expect(cliLinkStatus(deps).state).toBe('blocked');
    expect(() => installCliLink(deps)).toThrow(/is a file, not a link/);
    expect(removeCliLink(deps).state).toBe('blocked');
  });

  it('removes only its own link', () => {
    const deps = setup();
    installCliLink(deps);
    expect(removeCliLink(deps).state).toBe('missing');
  });

  it('waits until the app is moved out of its temporary copy', () => {
    const deps = {
      ...setup(),
      launcher: '/private/var/folders/x/AppTranslocation/1/d/Strukt.app/r/bin/strukt',
    };
    expect(cliLinkStatus(deps).state).toBe('translocated');
    expect(() => installCliLink(deps)).toThrow(/Applications folder/);
  });

  it('has nothing to link in a development build', () => {
    const deps = setup(null);
    expect(cliLinkStatus(deps).state).toBe('unavailable');
    expect(() => installCliLink(deps)).toThrow(/Only the installed app/);
  });
});
