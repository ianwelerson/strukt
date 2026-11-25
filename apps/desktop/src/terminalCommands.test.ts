import { describe, expect, it } from 'vitest';
import { terminalScript } from './terminalCommands';

describe('Terminal commands', () => {
  it('signs the GitHub CLI in to the host of the configured API root', () => {
    expect(terminalScript('gh-auth-login', {})).toContain('gh auth login --hostname github.com ');
    const ghe = { STRUKT_GITHUB_API_URL: 'https://git.acme.dev/api/v3' };
    expect(terminalScript('gh-auth-login', ghe)).toContain('--hostname git.acme.dev ');
    expect(terminalScript('gh-install', ghe)).toContain('--hostname git.acme.dev ');
    expect(terminalScript('gh-auth-login', { STRUKT_GITHUB_API_URL: 'https://api.acme.ghe.com' })).toContain(
      '--hostname acme.ghe.com ',
    );
  });

  it('runs only the commands it names', () => {
    expect(terminalScript('toString', {})).toBeNull();
    expect(terminalScript('rm -rf ~', {})).toBeNull();
    expect(terminalScript(42, {})).toBeNull();
    expect(terminalScript('claude-login', {})).toContain('claude auth login');
  });
});
