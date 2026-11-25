import { describe, expect, it } from 'vitest';
import { githubHostOf, isGithubHost } from './github';

describe('githubHostOf', () => {
  it('gives the web host of a GitHub API root', () => {
    expect(githubHostOf(undefined)).toBe('github.com');
    expect(githubHostOf('')).toBe('github.com');
    expect(githubHostOf('https://api.github.com')).toBe('github.com');
    expect(githubHostOf('https://api.acme.ghe.com/')).toBe('acme.ghe.com');
    expect(githubHostOf('https://Git.Acme.dev/api/v3')).toBe('git.acme.dev');
    // A stand-in server on this Mac still means github.com remotes.
    expect(githubHostOf('http://127.0.0.1:4567')).toBe('github.com');
    expect(githubHostOf('http://localhost:4567')).toBe('github.com');
    expect(githubHostOf('not a url')).toBe('github.com');
  });

  it('takes only plain host names for a command line', () => {
    expect(isGithubHost('git.acme.dev')).toBe(true);
    expect(isGithubHost('127.0.0.1:4567')).toBe(true);
    expect(isGithubHost('x;rm -rf ~')).toBe(false);
    expect(isGithubHost('$(id)')).toBe(false);
  });
});
