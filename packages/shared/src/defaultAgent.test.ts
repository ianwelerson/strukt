import { describe, expect, it } from 'vitest';
import { bestFitAgent, defaultAgentFor, smallModelFor, type AgentOption } from './defaultAgent';

const agent = (id: string, over: Partial<AgentOption> = {}): AgentOption => ({
  id,
  displayName: id,
  connected: true,
  experimental: id !== 'claude',
  places: id === 'claude' ? null : { space: false, home: true, review: true },
  ...over,
});

describe('the default agent (ADR 0034, amended)', () => {
  it('is Claude when it is connected and you chose nothing else', () => {
    expect(defaultAgentFor([agent('claude'), agent('x')], 'claude')).toEqual({
      kind: 'agent',
      id: 'claude',
      why: 'claude',
    });
    expect(defaultAgentFor([agent('claude')], null)).toMatchObject({ id: 'claude' });
  });

  it('is the agent you chose while it is connected, else Claude', () => {
    expect(defaultAgentFor([agent('claude'), agent('x')], 'x')).toEqual({
      kind: 'agent',
      id: 'x',
      why: 'chosen',
    });
    expect(defaultAgentFor([agent('claude'), agent('x', { connected: false })], 'x')).toMatchObject({
      id: 'claude',
    });
  });

  it('with no Claude, suggests the connected agent that fits best and asks', () => {
    const agents = [
      agent('claude', { connected: false }),
      agent('reviews-only', { places: { space: false, home: false, review: true } }),
      agent('spaces', { places: { space: true, home: false, review: true } }),
      agent('off', { connected: false, places: { space: true, home: true, review: true } }),
    ];
    const answer = defaultAgentFor(agents, 'claude');
    expect(answer).toMatchObject({ kind: 'ask', suggestion: { id: 'spaces' } });
    expect(defaultAgentFor([agent('claude', { connected: false })], 'claude')).toEqual({ kind: 'none' });
  });

  it('ranks spaces over Home over reviews, and stable before experimental on a tie', () => {
    const all = { space: true, home: true, review: true };
    expect(
      bestFitAgent([agent('b', { places: all }), agent('a', { places: all, experimental: false })])?.id,
    ).toBe('a');
    expect(
      bestFitAgent([agent('home'), agent('space', { places: { space: true, home: false, review: false } })])
        ?.id,
    ).toBe('space');
    expect(bestFitAgent([])).toBeNull();
  });
});

describe('small calls', () => {
  const claudeSmall = { id: 'claude-small', agent: 'claude', connected: true };
  const xSmall = { id: 'x-small', agent: 'x', connected: true };
  const generator = { id: 'gen', agent: null, connected: true };

  it('use Claude’s small model while Claude is the default', () => {
    expect(smallModelFor('claude', [generator, xSmall, claudeSmall])).toBe('claude-small');
  });

  it('follow the default: its own small model, else a text generator, else Claude’s', () => {
    expect(smallModelFor('x', [claudeSmall, generator, xSmall])).toBe('x-small');
    expect(smallModelFor('x', [claudeSmall, generator])).toBe('gen');
    expect(smallModelFor('x', [claudeSmall])).toBe('claude-small');
    expect(smallModelFor('x', [{ ...claudeSmall, connected: false }])).toBeNull();
  });
});
