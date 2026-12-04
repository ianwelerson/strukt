import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain ESM script with no types.
import {
  channel,
  isPrerelease,
  missingSection,
  nextDirectoryTag,
  notesHeading,
  orcaPluginKey,
  orcaReleaseNotes,
  orcaReleaseTitle,
  withCatalogRelease,
  orcaTag,
  parseVersion,
  releaseNotes,
  section,
} from '../scripts/release-notes.mjs';
// @ts-expect-error: a plain ESM script with no types.
import { engineProblems, parseArgs, versionProblems, yesNo } from '../scripts/check-build.mjs';

const CHANGELOG = [
  '# Changelog',
  '',
  'Intro.',
  '',
  '## Unreleased',
  '',
  '- Something new.',
  '',
  '## 0.9.1-alpha.2',
  '',
  '### Setup',
  '',
  '- Faster.',
  '',
  '## 0.9.0',
  '',
  '- Stable notes.',
  '',
].join('\n');

describe('release versions', () => {
  it('reads versions with or without the v', () => {
    expect(parseVersion('v0.9.1-alpha.1')).toBe('0.9.1-alpha.1');
    expect(parseVersion(' 1.0.0 ')).toBe('1.0.0');
    expect(parseVersion('1.0')).toBeNull();
    expect(parseVersion('1.0.0; rm -rf /')).toBeNull();
    expect(parseVersion(undefined)).toBeNull();
  });

  it('publishes test versions and keeps stable ones for a person', () => {
    expect(channel('0.9.1-alpha.1')).toBe('test');
    expect(channel('0.9.1-test.3')).toBe('test');
    expect(channel('0.9.1')).toBe('stable');
  });
});

describe('release notes', () => {
  it("takes a version's own section, then its base version's", () => {
    expect(notesHeading(CHANGELOG, '0.9.1-alpha.2')).toBe('0.9.1-alpha.2');
    expect(notesHeading(CHANGELOG, '0.9.0-alpha.9')).toBe('0.9.0');
    expect(notesHeading(CHANGELOG, '0.9.2')).toBeNull();
    expect(releaseNotes(CHANGELOG, '0.9.1-alpha.2')).toBe('### Setup\n\n- Faster.');
    expect(releaseNotes(CHANGELOG, '0.9.0')).toBe('- Stable notes.');
  });

  it('falls back to Unreleased for a version with no section', () => {
    expect(releaseNotes(CHANGELOG, '0.0.0-test.12')).toBe('- Something new.');
    expect(releaseNotes('# Changelog\n', '0.0.0-test.12')).toBe('');
  });

  it('names the sections a version could use when it has none', () => {
    expect(missingSection('0.9.2-alpha.1')).toBe(
      'CHANGELOG.md has no "## 0.9.2-alpha.1" or "## 0.9.2" section. Add the version\'s notes first.',
    );
    expect(missingSection('0.9.2')).toBe(
      'CHANGELOG.md has no "## 0.9.2" section. Add the version\'s notes first.',
    );
  });

  it('matches whole headings only', () => {
    expect(section(CHANGELOG, '0.9')).toBeNull();
    expect(section(CHANGELOG, '0.9.1')).toBeNull();
  });

  it("prints the real changelog's notes and checks a version has them", () => {
    const script = new URL('../scripts/release-notes.mjs', import.meta.url).pathname;
    const changelog = readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8');
    const newest = /^## (\d+\.\d+\.\d+\S*)$/m.exec(changelog)?.[1];
    expect(newest).toBeDefined();
    const out = execFileSync(process.execPath, [script, newest!], { encoding: 'utf8' });
    expect(out.trim()).toBe(releaseNotes(changelog, newest));
    expect(out.trim().length).toBeGreaterThan(0);
    expect(() =>
      execFileSync(process.execPath, [script, '999.0.0', '--check'], { encoding: 'utf8', stdio: 'pipe' }),
    ).toThrow();
  });
});

describe('Orca plugin releases', () => {
  const PLUGIN_CHANGELOG = '# Changelog\n\nIntro.\n\n## 0.2.0\n\n- New.\n\n## 0.1.0\n\nThe first release.\n';

  it('tags each plugin with its own name and version', () => {
    expect(orcaTag('strukt', '0.1.0')).toBe('orca-strukt-v0.1.0');
    expect(orcaTag('dashboards', '0.2.0')).toBe('orca-dashboards-v0.2.0');
  });

  it('tags the catalog for Orca’s directory with the next patch after the highest bare tag', () => {
    expect(nextDirectoryTag([])).toBe('v0.1.0');
    expect(nextDirectoryTag(['v0.1.0', 'orca-strukt-v0.2.0', 'mac-v0.2.0-alpha.1'])).toBe('v0.1.1');
    expect(nextDirectoryTag(['v1.0.9', 'v1.0.10', 'v1.2.0', 'v0.9.0-alpha.18'])).toBe('v1.2.1');
    expect(nextDirectoryTag(['v0.9.0-alpha.18', 'skills-dashboards-v0.1.0'])).toBe('v0.1.0');
  });

  it('titles a release with its plugin and Orca, like Strukt for Mac', () => {
    expect(orcaReleaseTitle('Strukt', '0.1.0')).toBe('Strukt plugin for Orca 0.1.0');
    expect(orcaReleaseTitle('Strukt Editor', '0.2.0')).toBe('Strukt Editor plugin for Orca 0.2.0');
  });

  it('marks versions below 1.0.0 and versions with a suffix as pre-releases', () => {
    expect(isPrerelease('0.1.0')).toBe(true);
    expect(isPrerelease('1.0.0-beta.1')).toBe(true);
    expect(isPrerelease('1.0.0')).toBe(false);
    expect(isPrerelease('2.3.1')).toBe(false);
  });

  it('takes a plugin’s install key from the repo’s owner and the manifest id', () => {
    expect(orcaPluginKey('ianwelerson/strukt', 'strukt-dashboards')).toBe('ianwelerson.strukt-dashboards');
  });

  it('writes the notes from the version’s section, then how to install it', () => {
    const where = { repo: 'o/r', pluginKey: 'o.strukt' };
    const notes = orcaReleaseNotes(PLUGIN_CHANGELOG, '0.1.0', where);
    expect(notes.startsWith('The first release.')).toBe(true);
    expect(notes).not.toContain('New.');
    expect(notes).toContain('orca plugin catalog add o/r --ref release/orca\norca plugin install o.strukt');
    expect(() => orcaReleaseNotes(PLUGIN_CHANGELOG, '0.3.0', where)).toThrow('## 0.3.0');
  });

  it('adds a release to the catalog, newest first, and adds a plugin it doesn’t list', () => {
    const source = {
      kind: 'git',
      url: 'https://github.com/o/r.git',
      ref: 'release/orca',
      path: 'plugins/orca/strukt',
    };
    const one = withCatalogRelease(undefined, {
      id: 'o.strukt',
      source,
      description: 'd',
      entry: { version: '0.1.0' },
    });
    expect(one.catalogVersion).toBe(2);
    const two = withCatalogRelease(one, {
      id: 'o.strukt',
      source,
      description: 'd2',
      entry: { version: '0.2.0' },
    });
    expect(two.plugins).toHaveLength(1);
    expect(two.plugins[0].releases.map((r: { version: string }) => r.version)).toEqual(['0.2.0', '0.1.0']);
    expect(two.plugins[0].description).toBe('d2');
    const again = withCatalogRelease(two, {
      id: 'o.strukt',
      source,
      description: 'd2',
      entry: { version: '0.2.0', commit: 'b' },
    });
    expect(again.plugins[0].releases).toHaveLength(2);
    expect(again.plugins[0].releases[0].commit).toBe('b');
    const other = withCatalogRelease(two, {
      id: 'o.editor',
      source,
      description: 'e',
      entry: { version: '0.1.0' },
    });
    expect(other.plugins.map((p: { id: string }) => p.id)).toEqual(['o.strukt', 'o.editor']);
    expect(one.plugins[0].releases).toHaveLength(1);
    // Categories go on the plugin, not the release, and a release without them keeps the old ones.
    const filed = withCatalogRelease(two, {
      id: 'o.strukt',
      source,
      description: 'd2',
      categories: ['panels', 'commands'],
      entry: { version: '0.3.0' },
    });
    expect(filed.plugins[0].categories).toEqual(['panels', 'commands']);
    const kept = withCatalogRelease(filed, {
      id: 'o.strukt',
      source,
      description: 'd2',
      entry: { version: '0.3.1' },
    });
    expect(kept.plugins[0].categories).toEqual(['panels', 'commands']);
  });
});

describe('build check', () => {
  const runtime = { version: '0.9.1-alpha.1', build: '2739dc5b89c6', strukt: { signed: false } };

  it('passes a build that reports the tag and commit it was made from', () => {
    const want = { version: '0.9.1-alpha.1', build: '2739DC5B89C6aaaabbbbccccddddeeeeffff0000' };
    expect(versionProblems({ plistVersion: '0.9.1-alpha.1', runtime }, want)).toEqual([]);
    expect(engineProblems({ ok: true, version: '0.9.1-alpha.1', build: '2739dc5b89c6' }, want)).toEqual([]);
  });

  it('fails a build whose app, runtime or engine say another version', () => {
    const want = { version: '0.9.1-alpha.2', build: 'deadbeef0000' };
    expect(versionProblems({ plistVersion: '0.9.1-alpha.1', runtime }, want)).toEqual([
      'Info.plist says 0.9.1-alpha.1, not 0.9.1-alpha.2.',
      'The runtime says 0.9.1-alpha.1, not 0.9.1-alpha.2.',
      'The runtime was built from 2739dc5b89c6, not deadbeef0000.',
    ]);
    expect(
      engineProblems({ ok: true, version: '0.9.1-alpha.1', build: 'x' }, { version: '0.9.1-alpha.1' }),
    ).toEqual([]);
    expect(engineProblems(null, want)).toEqual(['The engine did not answer its health check.']);
  });

  it('fails a build made to update from a local test feed', () => {
    const want = { version: '0.9.1-alpha.1' };
    const local = {
      ...runtime,
      strukt: { signed: false, testFeed: true, updateUrl: 'http://127.0.0.1:8123' },
    };
    expect(versionProblems({ plistVersion: '0.9.1-alpha.1', runtime: local }, want)).toEqual([
      'The app updates from a local test feed. Build it without STRUKT_UPDATE_TEST_URL.',
    ]);
  });

  it('reads its options', () => {
    expect(parseArgs(['a.dmg', '--version', 'v1.0.0', '--signed=yes'])).toMatchObject({
      version: '1.0.0',
      signed: true,
      notarized: false,
      timeoutMs: 90_000,
    });
    expect(parseArgs(['a.dmg', '--version', '1.0.0']).signed).toBeUndefined();
    expect(() => parseArgs(['a.dmg'])).toThrow(/--version/);
    expect(() => parseArgs(['--version', '1.0.0'])).toThrow(/one DMG/);
    expect(yesNo('no', 'signed')).toBe(false);
    expect(() => yesNo('maybe', 'signed')).toThrow(/yes or no/);
  });
});
