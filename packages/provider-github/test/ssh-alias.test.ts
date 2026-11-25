import { memorySecrets } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import { createGitHubProvider, hostnameFromSshConfig, isSshRemote, sshHostResolver } from '../src';

const SSH_G = `user git
hostname github.com
port 22
identityfile ~/.ssh/id_work
`;

describe('SSH host aliases', () => {
  it('reads the host name from ssh -G and caches each answer', () => {
    const asked: string[] = [];
    const resolve = sshHostResolver({
      run: (alias) => {
        asked.push(alias);
        if (alias === 'broken') throw new Error('ssh failed');
        return alias === 'gh-work' ? SSH_G : `hostname ${alias}\n`;
      },
    });
    expect(resolve('gh-work')).toBe('github.com');
    expect(resolve('gh-work')).toBe('github.com');
    expect(resolve('gitlab.com')).toBe('gitlab.com');
    expect(resolve('broken')).toBeNull();
    expect(resolve('broken')).toBeNull();
    // Never something ssh would read as an option.
    expect(resolve('-oProxyCommand=evil')).toBeNull();
    expect(asked).toEqual(['gh-work', 'gitlab.com', 'broken']);
    expect(hostnameFromSshConfig('user git\n')).toBeNull();
  });

  it('tells SSH remotes from HTTPS ones', () => {
    expect(isSshRemote('git@gh-work:acme/harbor.git')).toBe(true);
    expect(isSshRemote('gh-work:acme/harbor')).toBe(true);
    expect(isSshRemote('ssh://git@gh-work/acme/harbor.git')).toBe(true);
    expect(isSshRemote('https://github.com/acme/harbor.git')).toBe(false);
    expect(isSshRemote('https://gh-work/acme/harbor.git')).toBe(false);
  });

  it('claims a remote whose SSH alias points at GitHub, and only SSH ones', () => {
    const gh = createGitHubProvider({
      secrets: memorySecrets({}),
      sshHost: (alias) => ({ 'gh-work': 'github.com', 'gl-work': 'gitlab.com' })[alias] ?? null,
    });
    const repo = { host: 'github', owner: 'acme', name: 'harbor' };
    expect(gh.parseRemote('git@gh-work:acme/harbor.git')).toEqual(repo);
    expect(gh.parseRemote('ssh://git@gh-work/acme/harbor.git')).toEqual(repo);
    expect(gh.parseRemote('git@github.com:acme/harbor.git')).toEqual(repo);
    expect(gh.parseRemote('git@gl-work:acme/harbor.git')).toBeNull();
    // An alias means nothing in an HTTPS URL.
    expect(gh.parseRemote('https://gh-work/acme/harbor.git')).toBeNull();
  });
});
