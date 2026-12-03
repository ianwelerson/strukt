/**
 * Codex as an experimental integration (ADR 0034): off, nothing builds or runs it. On, it joins the
 * registry as experimental and never as the default by itself. Its card's gaps and places come
 * from its capabilities.
 */
import { agentGaps, agentPlaces, placesLabel } from '@strukt/shared';
import { memorySecretStore, ProviderRegistry, syncExperimental } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import { codexDefinition } from '../src/definition';
import { CODEX_AGENT_STATE, CODEX_CAPABILITIES } from '../src/profile';
import { agentStateFor } from '@strukt/policy';

describe('the Codex definition', () => {
  it('is never built while its switch is off', () => {
    const def = codexDefinition({ secrets: memorySecretStore() });
    let built = 0;
    const counted = { ...def, create: () => (built++, def.create()) };
    const registry = new ProviderRegistry();
    syncExperimental(registry, [counted], () => false);
    expect(built).toBe(0);
    expect(registry.manifest('agent', 'codex')).toBeUndefined();
  });

  it('registers as an experimental agent when on, with its key, state folder and skills', () => {
    const registry = new ProviderRegistry();
    syncExperimental(registry, [codexDefinition({ secrets: memorySecretStore() })], () => true);
    const m = registry.manifest('agent', 'codex')!;
    expect(m).toMatchObject({
      stability: 'experimental',
      tested: false,
      auth: 'api_key',
      secret: 'codex.apiKey',
      agentState: { dirs: ['~/.codex'], envVar: 'CODEX_HOME' },
      skills: { roots: true, folder: { cliAgent: 'codex' } },
    });
    expect(registry.experimental('agent', 'codex')).toBe(true);
  });

  it('runs in spaces, Home and reviews, and lists what it can’t do yet', () => {
    expect(agentPlaces(CODEX_CAPABILITIES)).toEqual({ space: true, home: true, review: true });
    expect(placesLabel(CODEX_CAPABILITIES)).toBe('Spaces, Home and reviews');
    expect(agentGaps(CODEX_CAPABILITIES)).toEqual([
      'May run commands itself, not through Strukt',
      'Usage is estimated',
    ]);
  });

  it('moves its state folder with CODEX_HOME', () => {
    const state = agentStateFor(CODEX_AGENT_STATE, '/Users/me', { CODEX_HOME: '/Volumes/work/codex' });
    expect(state.dirs).toEqual(['/Volumes/work/codex']);
    expect(state.protected).toEqual(
      expect.arrayContaining(['config.toml', 'AGENTS.md', 'hooks', 'rules', 'skills']),
    );
  });
});
