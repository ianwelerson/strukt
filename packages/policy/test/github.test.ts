import { describe, expect, it } from 'vitest';
import { githubReadOnly } from '../src/github';

const ok = (...a: string[]) => githubReadOnly(a).ok;

describe("the github tool's read-only gh", () => {
  it('runs commands that only read', () => {
    expect(ok('pr', 'view', '12', '--json', 'title,body')).toBe(true);
    expect(ok('pr', 'list', '-R', 'a/b', '-L', '5')).toBe(true);
    expect(ok('pr', 'checks', '12')).toBe(true);
    expect(ok('pr', 'diff', '12')).toBe(true);
    expect(ok('-R', 'a/b', 'issue', 'view', '3')).toBe(true);
    expect(ok('run', 'view', '99', '--log-failed')).toBe(true);
    expect(ok('run', 'list', '-w', 'ci.yml')).toBe(true);
    expect(ok('repo', 'view', '--json', 'name')).toBe(true);
    expect(ok('search', 'prs', 'is:open')).toBe(true);
    expect(ok('auth', 'status')).toBe(true);
    expect(ok('api', 'repos/a/b/pulls', '--paginate', '--jq', '.[].title')).toBe(true);
    expect(ok('api', '-X', 'GET', 'repos/a/b')).toBe(true);
    expect(ok('--version')).toBe(true);
  });

  it('refuses anything that changes GitHub, prints the token or opens a browser', () => {
    for (const a of [
      ['pr', 'merge', '12'],
      ['pr', 'create', '--fill'],
      ['pr', 'ready', '12'],
      ['pr', 'review', '12', '--approve'],
      ['pr', 'comment', '12', '-b', 'hi'],
      ['pr', 'close', '12'],
      ['issue', 'create'],
      ['run', 'rerun', '9'],
      ['repo', 'delete', 'a/b'],
      ['release', 'create', 'v1'],
      ['auth', 'token'],
      ['auth', 'status', '-t'],
      ['auth', 'status', '--show-token'],
      ['api', '-X', 'POST', 'repos/a/b/issues'],
      ['api', '--method=DELETE', 'repos/a/b'],
      ['api', '-XPATCH', 'repos/a/b'],
      ['api', 'repos/a/b/issues', '-f', 'title=x'],
      ['api', 'repos/a/b/issues', '--raw-field', 'title=x'],
      ['api', 'repos/a/b/issues', '--input', 'body.json'],
      ['api', 'graphql', '-f', 'query=mutation{}'],
      ['api', 'graphql'],
      ['pr', 'view', '12', '--web'],
      ['pr', 'view', '12', '-w'],
      ['pr', 'checks', '12', '--watch'],
      ['alias', 'set', 'm', 'pr merge'],
      ['extension', 'install', 'x/y'],
      ['secret', 'list'],
      [],
    ])
      expect(githubReadOnly(a).ok, a.join(' ')).toBe(false);
    const r = githubReadOnly(['pr', 'merge', '1']);
    expect(!r.ok && r.reason).toMatch(/Ask the user/);
  });

  it('points pr create at the open_draft_pr tool', () => {
    const r = githubReadOnly(['pr', 'create', '--draft', '--title', 'T', '--body', 'B']);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/push_branch, then call open_draft_pr/);
  });
});
