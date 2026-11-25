import { describe, expect, it } from 'vitest';
import { buildInfoOf, compareBuilds, compareVersions, describeBuild } from './versions';

describe('versions', () => {
  it('orders versions the semver way', () => {
    expect(compareVersions('0.4.0', '0.4.0')).toBe(0);
    expect(compareVersions('0.4.0', '0.10.0')).toBe(-1);
    expect(compareVersions('1.0.0', '0.99.99')).toBe(1);
    expect(compareVersions('v0.4.1', '0.4.0')).toBe(1);
    expect(compareVersions('0.4.0-test.2', '0.4.0')).toBe(-1);
    expect(compareVersions('0.4.0-test.2', '0.4.0-test.10')).toBe(-1);
    expect(compareVersions('0.4.0-alpha', '0.4.0-beta')).toBe(-1);
    expect(compareVersions('0.4.0-1', '0.4.0-alpha')).toBe(-1);
    expect(compareVersions('0.4.0+abc', '0.4.0')).toBe(0);
    expect(compareVersions('nonsense', '0.0.1')).toBe(-1);
  });

  it('compares a running daemon with this build', () => {
    const app = { version: '0.4.0', build: 'aaaaaaaaaaaa' };
    expect(compareBuilds(app, app)).toBe('same');
    expect(compareBuilds(app, { version: '0.3.2', build: 'bbbbbbbbbbbb' })).toBe('older');
    expect(compareBuilds(app, { version: '0.5.0', build: 'bbbbbbbbbbbb' })).toBe('newer');
    expect(compareBuilds(app, { version: '0.4.0', build: 'bbbbbbbbbbbb' })).toBe('different');
    // From the sources on either side (pnpm dev, the CLI in the repo): nothing to compare.
    expect(compareBuilds(app, { version: '0.0.0' })).toBe('unknown');
    expect(compareBuilds({ version: '0.0.0', build: 'dev' }, app)).toBe('unknown');
  });

  it('reads a build from a package file', () => {
    expect(buildInfoOf({ version: '0.4.0', build: 'abcdef123456' })).toEqual({
      version: '0.4.0',
      build: 'abcdef123456',
    });
    expect(buildInfoOf({ version: '0.0.0' })).toEqual({ version: '0.0.0', build: 'dev' });
    expect(buildInfoOf({ version: '1.0.0', build: 'not a commit' }).build).toBe('dev');
    expect(buildInfoOf(null)).toEqual({ version: '0.0.0', build: 'dev' });
    expect(describeBuild({ version: '0.4.0', build: 'abcdef1234567890' })).toBe('0.4.0 (abcdef123456)');
    expect(describeBuild({ version: '0.0.0' })).toBe('0.0.0 (from source)');
  });
});
