import { describe, expect, it, vi } from 'vitest';
import {
  assetPlan,
  buildEnv,
  machineChecks,
  notesText,
  parseOptions,
  planLines,
  R2_DEFAULT_ACCOUNT_ID,
  r2SetupHelp,
  readR2Credentials,
  readRepo,
  Redactor,
  releaseChecks,
  releaseFiles,
  servedSummary,
  serviceGaps,
  sha256sums,
  type Options,
  type Result,
  type Run,
} from '../scripts/release-local';

const ok = (stdout = ''): Result => ({ status: 0, stdout, stderr: '' });
const no = (stderr = 'failed'): Result => ({ status: 1, stdout: '', stderr });

/** A fake command runner: the first matching `cmd args…` prefix answers. Records every call. */
function fakeRun(answers: Record<string, Result>, fallback: Result = ok()) {
  const calls: string[] = [];
  const run: Run = (cmd, args) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    const key = Object.keys(answers)
      .sort((a, b) => b.length - a.length)
      .find((k) => line === k || line.startsWith(`${k} `));
    return key ? answers[key]! : fallback;
  };
  return { run, calls };
}

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const CHANGELOG = '# Changelog\n\n## 0.9.1-alpha.1\n\n- New.\n\n## 0.9.0\n\n- Old.\n';
const SECRET = 'f'.repeat(64);
const KEY_ID = '0123456789abcdef0123456789abcdef';

const options = (more: Partial<Options> = {}): Options => ({
  version: '0.9.1-alpha.1',
  dryRun: true,
  skipBuild: false,
  yes: false,
  readOnly: false,
  skipServices: false,
  ...more,
});

describe('options', () => {
  it('takes one version and the known flags', () => {
    expect(parseOptions(['v0.9.1-alpha.1', '--dry-run', '--skip-build'])).toEqual(
      options({ dryRun: true, skipBuild: true }),
    );
    expect(() => parseOptions([])).toThrow(/Give one version/);
    expect(() => parseOptions(['0.9'])).toThrow(/not a version/);
    expect(() => parseOptions(['0.9.1', '--force'])).toThrow(/Unknown option --force/);
  });
});

describe('release checks', () => {
  const base = { fetched: true, branch: 'main', dirty: false, head: HEAD, originMain: HEAD, tagCommit: null };

  it('passes main at origin/main with notes and a free tag', () => {
    const rows = releaseChecks(base, '0.9.1-alpha.1', CHANGELOG);
    expect(rows.every((r) => r.ok)).toBe(true);
    expect(rows.map((r) => r.text)).toContain('mac-v0.9.1-alpha.1 is free.');
  });

  it('allows a re-run when the tag is already on this commit', () => {
    const rows = releaseChecks({ ...base, tagCommit: HEAD }, '0.9.1-alpha.1', CHANGELOG);
    expect(rows.every((r) => r.ok)).toBe(true);
    expect(rows.at(-1)?.text).toMatch(/already on this commit: a re-run/);
  });

  it('says every reason it would stop, as pnpm release does', () => {
    const rows = releaseChecks(
      {
        fetched: false,
        branch: 'feature',
        dirty: true,
        head: HEAD,
        originMain: OTHER,
        tagCommit: OTHER,
      },
      '0.9.2',
      CHANGELOG,
    );
    expect(rows.filter((r) => !r.ok).map((r) => r.text)).toEqual([
      "Couldn't fetch origin.",
      'Release from main. Switch to main first.',
      'There are uncommitted changes. Commit or stash them first.',
      'main differs from origin/main. Push or pull first.',
      'CHANGELOG.md has no "## 0.9.2" section. Add the version\'s notes first.',
      'mac-v0.9.2 exists already, on another commit (bbbbbbbb). A tag never moves: release a new version.',
    ]);
  });

  it('keeps the v tag of a version tagged before per-product tags', () => {
    const rows = releaseChecks(
      { ...base, tagCommit: HEAD },
      '0.1.0-alpha',
      '## 0.1.0-alpha\n\n- First',
      'v0.1.0-alpha',
    );
    expect(rows.at(-1)?.text).toBe(
      'v0.1.0-alpha is already on this commit: a re-run, nothing is tagged again.',
    );
  });

  it('reads the repo through git after fetching tags', () => {
    const { run, calls } = fakeRun({
      'git tag --list v1.0.0': ok('v1.0.0'),
      'git rev-list -n 1 v1.0.0': ok(HEAD),
      'git rev-parse --abbrev-ref HEAD': ok('main'),
      'git status --porcelain': ok(''),
      'git rev-parse HEAD': ok(HEAD),
      'git rev-parse origin/main': ok(HEAD),
      'git ls-remote --tags origin refs/tags/v1.0.0': ok(`${HEAD}\trefs/tags/v1.0.0`),
    });
    expect(readRepo(run, 'v1.0.0')).toEqual({
      fetched: true,
      branch: 'main',
      dirty: false,
      head: HEAD,
      originMain: HEAD,
      tagCommit: HEAD,
      tagOnOrigin: true,
    });
    expect(calls[0]).toBe('git fetch --quiet --tags origin');
  });
});

describe('this Mac', () => {
  const ready = {
    'gh auth status': ok(),
    'gh repo view': ok('owner/strukt'),
    'aws --version': ok('aws-cli/2'),
    'xcode-select -p': ok('/Library/Developer/CommandLineTools'),
    'arch -x86_64 /usr/bin/true': ok(),
    'security find-generic-password -s strukt-release -a R2_ACCESS_KEY_ID -w': ok(KEY_ID),
    'security find-generic-password -s strukt-release -a R2_SECRET_ACCESS_KEY -w': ok(SECRET),
  };

  it('passes with every tool and the R2 credentials in the Keychain', () => {
    const { run } = fakeRun(ready, no('The specified item could not be found in the keychain.'));
    const m = machineChecks({ platform: 'darwin', arch: 'arm64', env: {}, run }, options());
    expect(m.checks.filter((c) => !c.ok)).toEqual([]);
    expect(m.repo).toBe('owner/strukt');
    expect(m.r2.values).toEqual({
      R2_ACCOUNT_ID: R2_DEFAULT_ACCOUNT_ID,
      R2_ACCESS_KEY_ID: KEY_ID,
      R2_SECRET_ACCESS_KEY: SECRET,
    });
    const printed = JSON.stringify(m.checks);
    expect(printed).not.toContain(KEY_ID);
    expect(printed).not.toContain(SECRET);
  });

  it('says how to fix each missing piece, before anything is built', () => {
    const { run } = fakeRun({ 'gh auth status': ok(), 'gh repo view': ok('owner/strukt') }, no());
    const m = machineChecks(
      {
        platform: 'darwin',
        arch: 'arm64',
        env: { APPLE_SIGNING_IDENTITY: 'Developer ID Application: X' },
        run,
      },
      options(),
    );
    const failed = m.checks.filter((c) => !c.ok);
    expect(failed.map((c) => c.fix?.split('\n')[0])).toEqual([
      expect.stringMatching(/^Unset it/),
      'brew install awscli',
      'xcode-select --install',
      'The upload to downloads.strukt.app needs an R2 API token. Once:',
    ]);
  });

  it('builds only on Apple silicon, and never asks for Rosetta (ADR 0060)', () => {
    const { run, calls } = fakeRun(ready, no());
    const intel = machineChecks({ platform: 'darwin', arch: 'x64', env: {}, run }, options());
    expect(intel.checks.filter((c) => !c.ok).map((c) => c.text)).toEqual([
      expect.stringMatching(/^Releases build on an Apple silicon Mac/),
    ]);
    machineChecks({ platform: 'darwin', arch: 'arm64', env: {}, run }, options());
    expect(calls).not.toContain('arch -x86_64 /usr/bin/true');
  });
});

describe('R2 credentials', () => {
  it('reads the environment first, then the Keychain, never printing a value', () => {
    const { run, calls } = fakeRun(
      {
        'security find-generic-password -s strukt-release -a R2_SECRET_ACCESS_KEY -w': ok(`${SECRET}\n`),
      },
      no(),
    );
    const r2 = readR2Credentials({ R2_ACCESS_KEY_ID: KEY_ID }, run);
    expect(r2.sources).toEqual({
      R2_ACCOUNT_ID: 'default',
      R2_ACCESS_KEY_ID: 'environment',
      R2_SECRET_ACCESS_KEY: 'Keychain',
    });
    expect(r2.values.R2_SECRET_ACCESS_KEY).toBe(SECRET);
    expect(r2.missing).toEqual([]);
    // The Keychain is asked by service and account, and the value comes back on stdout only.
    expect(calls).toContain('security find-generic-password -s strukt-release -a R2_SECRET_ACCESS_KEY -w');
    expect(calls).not.toContain('security find-generic-password -s strukt-release -a R2_ACCESS_KEY_ID -w');
  });

  it('lists what is missing, and the setup never holds a value', () => {
    const { run } = fakeRun({}, no('The specified item could not be found in the keychain.'));
    const r2 = readR2Credentials({}, run);
    expect(r2.missing).toEqual(['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']);
    const help = r2SetupHelp(r2.missing);
    expect(help).toContain('security add-generic-password -U -s strukt-release -a R2_ACCESS_KEY_ID -w');
    expect(help).toContain('security add-generic-password -U -s strukt-release -a R2_SECRET_ACCESS_KEY -w');
    expect(help).toContain('R2 Object Storage › Manage API tokens');
    expect(help).toContain('Object Read & Write');
    expect(help).toMatch(/strukt bucket only/);
  });

  it("refuses an account id that isn't one", () => {
    const { run } = fakeRun({}, ok(KEY_ID));
    expect(readR2Credentials({ R2_ACCOUNT_ID: 'not-an-id' }, run).missing).toEqual(['R2_ACCOUNT_ID']);
  });

  it('keeps the R2 keys out of the build', () => {
    const env = buildEnv(
      {
        PATH: '/bin',
        R2_ACCESS_KEY_ID: KEY_ID,
        R2_SECRET_ACCESS_KEY: SECRET,
        STRUKT_UPDATE_TEST_URL: 'http://127.0.0.1:1',
        STRUKT_E2E: '1',
      },
      { version: '0.9.1-alpha.1', commit: HEAD, repo: 'owner/strukt' },
    );
    expect(env).toEqual({
      PATH: '/bin',
      VERSION: '0.9.1-alpha.1',
      STRUKT_BUILD_ID: HEAD,
      STRUKT_UPDATE_REPO: 'owner/strukt',
    });
  });
});

describe('redaction', () => {
  it('removes known values everywhere and key-shaped text from what commands print', () => {
    const r = new Redactor();
    r.add(KEY_ID);
    r.add(SECRET);
    r.add('ghs_short');
    r.add('abc'); // too short to be a secret: kept
    const line = `aws: key ${KEY_ID} secret ${SECRET} token ghs_short abc`;
    expect(r.values(line)).toBe('aws: key [redacted] secret [redacted] token [redacted] abc');
    expect(r.clean(`Authorization: Bearer xyz.abc and gho_${'A'.repeat(36)}`)).not.toMatch(/xyz\.abc|gho_A/);
  });

  it('keeps checksums in our own lines', () => {
    const r = new Redactor();
    r.add(KEY_ID);
    const sum = 'c'.repeat(64);
    expect(r.values(`${sum}  Strukt-1.0.0-arm64.dmg`)).toBe(`${sum}  Strukt-1.0.0-arm64.dmg`);
  });
});

describe('release files', () => {
  it('names the Apple silicon DMG and ZIP, and no Intel ones (ADR 0060)', () => {
    expect(releaseFiles('1.0.0')).toEqual(['Strukt-1.0.0-arm64.dmg', 'Strukt-darwin-arm64-1.0.0.zip']);
  });

  it('writes SHA256SUMS.txt as sha256sum does', () => {
    expect(
      sha256sums([
        { name: 'b.zip', sha256: '2'.repeat(64) },
        { name: 'a.dmg', sha256: '1'.repeat(64) },
      ]),
    ).toBe(`${'1'.repeat(64)}  a.dmg\n${'2'.repeat(64)}  b.zip\n`);
  });

  it('uploads only the missing assets, so a second run uploads nothing', () => {
    const local = [
      { name: 'a.dmg', path: '/x/a.dmg', size: 10, sha256: '1'.repeat(64) },
      { name: 'b.zip', path: '/x/b.zip', size: 20, sha256: '2'.repeat(64) },
      { name: 'SHA256SUMS.txt', path: '/x/S', size: 5, sha256: '3'.repeat(64) },
    ];
    const first = assetPlan(local, [], false);
    expect(first).toEqual({
      upload: ['a.dmg', 'b.zip', 'SHA256SUMS.txt'],
      replace: [],
      same: [],
      conflicts: [],
    });
    const remote = local.map((f) => ({ name: f.name, size: f.size, digest: `sha256:${f.sha256}` }));
    expect(assetPlan(local, remote, false)).toEqual({
      upload: [],
      replace: [],
      same: ['a.dmg', 'b.zip', 'SHA256SUMS.txt'],
      conflicts: [],
    });
    // Half done: one file made it before a failure.
    expect(assetPlan(local, remote.slice(0, 1), false).upload).toEqual(['b.zip', 'SHA256SUMS.txt']);
  });

  it('replaces a different file only on a draft', () => {
    const local = [{ name: 'a.dmg', path: '/x/a.dmg', size: 10, sha256: '1'.repeat(64) }];
    const remote = [{ name: 'a.dmg', size: 10, digest: `sha256:${'9'.repeat(64)}` }];
    expect(assetPlan(local, remote, true).replace).toEqual(['a.dmg']);
    expect(assetPlan(local, remote, false).conflicts).toEqual(['a.dmg']);
    expect(assetPlan(local, [{ name: 'a.dmg', size: 10 }], false).same).toEqual(['a.dmg']);
  });
});

describe('notes and services', () => {
  const TABLE = [
    '### Tested services',
    '',
    '| Service | Result | Steps |',
    '| --- | --- | --- |',
    '| Claude | **Not checked**: no Anthropic API key. | None |',
    '| GitHub | Passed | Read passed |',
    '| Linear | **Failed**: the key expired. | Connect failed |',
  ].join('\n');

  it('lists the services that were skipped or failed', () => {
    expect(serviceGaps(TABLE)).toEqual([
      'Claude: not checked, no Anthropic API key.',
      'Linear: failed, the key expired.',
    ]);
    expect(serviceGaps('### Tested services\n\n**Not checked** for this version: skipped.')).toEqual([
      '**Not checked** for this version: skipped.',
    ]);
  });

  it("builds the notes from the changelog and the tag's results", () => {
    const text = notesText('0.9.1-alpha.1', CHANGELOG, `Strukt 0.9.1-alpha.1\n\n${TABLE}\n`);
    expect(text).toMatch(/^Unsigned test build of Strukt 0\.9\.1-alpha\.1\./);
    expect(text).toContain('- New.');
    expect(text).toContain('| Linear | **Failed**');
  });
});

describe('the plan', () => {
  const input = {
    version: '0.9.1-alpha.1',
    tag: 'v0.9.1-alpha.1',
    head: HEAD,
    repo: 'owner/strukt',
    tagCommit: null,
    tagOnOrigin: false,
    skipBuild: false,
    services: 'pnpm release:services, every step.',
  };

  it('builds, checks, tags, publishes and uploads a test version, in order', () => {
    const text = planLines(input).join('\n');
    expect(text).toMatch(/1\. Tested services: pnpm release:services/);
    expect(text).toContain('pnpm --filter @strukt/desktop make --arch=<arch>');
    expect(text).toContain(`STRUKT_BUILD_ID=${HEAD}, STRUKT_UPDATE_REPO=owner/strukt`);
    expect(text).toContain('check-make.mjs');
    expect(text).toContain('Strukt-darwin-arm64-0.9.1-alpha.1.zip');
    expect(text).not.toContain('x64');
    expect(text).toMatch(/Tag v0\.9\.1-alpha\.1 on aaaaaaaa .* and push it/);
    expect(text).toContain('publish it as a prerelease');
    expect(text).toContain('alpha channel');
    const order = [
      'Tested services',
      'make --arch',
      'check-make',
      'SHA256SUMS',
      'Tag v',
      'GitHub release',
      'R2',
    ];
    const at = order.map((s) => text.indexOf(s));
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('reuses builds and an existing tag on a re-run, and keeps a stable version a draft', () => {
    const text = planLines({
      ...input,
      version: '1.0.0',
      tag: 'v1.0.0',
      tagCommit: HEAD,
      tagOnOrigin: true,
      skipBuild: true,
    }).join('\n');
    expect(text).toContain('Reuse the arm64 build');
    expect(text).not.toContain('make --arch');
    expect(text).toContain('already on this commit and on origin. Nothing to tag.');
    expect(text).toContain('leave it as a draft');
    expect(text).toContain('once you publish the draft');
  });

  it('says a tag on another commit stops the release', () => {
    const text = planLines({ ...input, tagCommit: OTHER, tagOnOrigin: true }).join('\n');
    expect(text).toContain('is on bbbbbbbb, not this commit');
  });
});

describe('what the downloads site serves', () => {
  it('reads each channel’s feed and says when /latest.json is behind Access', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/latest.json')) return new Response(null, { status: 302 });
      const current = u.includes('/alpha/') ? '0.9.1-alpha.1' : '';
      return Response.json({ currentRelease: current, releases: [] });
    });
    expect(await servedSummary(fetcher as unknown as typeof fetch)).toEqual([
      '/latest.json: behind Cloudflare Access (sign in at the address to see it).',
      'alpha feed, x64: 0.9.1-alpha.1',
      'alpha feed, arm64: 0.9.1-alpha.1',
      'stable feed, x64: empty',
      'stable feed, arm64: empty',
    ]);
  });
});
