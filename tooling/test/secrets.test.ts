import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain ESM script with no types.
import { scan } from '../scripts/secrets.mjs';

// Built at run time, so this file never holds a key-shaped string itself.
const fake = (prefix: string, n: number, alphabet = 'Ab3') =>
  prefix + alphabet.repeat(Math.ceil(n / 3)).slice(0, n);

describe('secrets check', () => {
  it('finds real-shaped keys and tokens', () => {
    const text = [
      `key = "${fake('sk-ant-api03-', 95)}"`,
      `token: ${fake('ghp_', 36)}`,
      `aws ${fake('AKIA', 16, 'ABC')}`,
      ['-----BEGIN', 'OPENSSH PRIVATE KEY-----'].join(' '),
      `CLAUDE_CODE_OAUTH_TOKEN=${fake('sk-ant-oat01-', 95)}`,
    ].join('\n');
    expect((scan(text) as [number, string][]).map(([line, name]) => `${line} ${name}`)).toEqual([
      '1 Anthropic API key',
      '2 GitHub token',
      '3 AWS access key',
      '4 Private key',
      '5 Anthropic API key',
    ]);
  });

  it('leaves short test keys, docs examples and allowed lines alone', () => {
    const text = [
      "await userEvent.type(key, 'sk-ant-api03-goodkeyxxxxxxxxxxx');",
      'placeholder="sk-ant-…"',
      `known = "${fake('ghp_', 36)}" // strukt:allow-secret`,
    ].join('\n');
    expect(scan(text)).toEqual([]);
  });
});
