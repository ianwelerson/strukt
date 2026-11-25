import { describe, expect, it } from 'vitest';
import { agentSdkVersion } from './version';

describe('agentSdkVersion', () => {
  it('reads the installed Agent SDK version', () => {
    expect(agentSdkVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('is null when the SDK cannot be found', () => {
    expect(
      agentSdkVersion(() => {
        throw new Error('not found');
      }),
    ).toBeNull();
    expect(agentSdkVersion(() => '/nowhere/sdk.mjs')).toBeNull();
  });
});
