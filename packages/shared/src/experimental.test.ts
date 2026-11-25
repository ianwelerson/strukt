import { describe, expect, it } from 'vitest';
import {
  agentGaps,
  agentPlaces,
  experimentalLabel,
  experimentalOn,
  pickerNote,
  placesLabel,
  whyNotIn,
  type AgentSafety,
} from './experimental';

const full: AgentSafety = {
  preToolHook: true,
  permissionCallback: true,
  sandbox: true,
  hostTools: true,
  mcp: true,
  contextUsage: true,
  skills: true,
  fork: true,
};

describe('experimental agents', () => {
  it('needs both switches on', () => {
    const s = (master: boolean, own: Record<string, boolean>) => ({
      'experimental.integrations': master,
      'experimental.providers': own,
    });
    expect(experimentalOn(s(false, { x: true }), 'x')).toBe(false);
    expect(experimentalOn(s(true, {}), 'x')).toBe(false);
    expect(experimentalOn(s(true, { x: true }), 'x')).toBe(true);
    expect(experimentalLabel('Sample agent')).toBe('Sample agent (experimental)');
  });

  it('runs in a space only with a sandbox and a way to ask', () => {
    expect(agentPlaces(full)).toEqual({ space: true, home: true, review: true });
    expect(agentPlaces({ ...full, sandbox: false })).toEqual({ space: false, home: true, review: true });
    expect(agentPlaces({ ...full, preToolHook: false })).toMatchObject({ space: true });
    expect(agentPlaces({ ...full, preToolHook: false, permissionCallback: false })).toEqual({
      space: false,
      home: false,
      review: true,
    });
    const none = { preToolHook: false, permissionCallback: false, sandbox: false };
    expect(agentPlaces(none)).toEqual({ space: false, home: false, review: false });
  });

  it('says why it can’t run somewhere, and nothing when it can', () => {
    expect(whyNotIn(full, 'space')).toBeNull();
    expect(whyNotIn({ ...full, sandbox: false }, 'space')).toBe(
      "It has no sandbox, so it can't run in spaces.",
    );
    expect(whyNotIn({ ...full, preToolHook: false, permissionCallback: false }, 'space')).toBe(
      "It can't ask before commands, so it can't run in spaces.",
    );
    expect(whyNotIn({ ...full, hostTools: false }, 'home')).toBe(
      "It can't run Strukt's tools, so it can't run as Home.",
    );
  });

  it('names where it runs', () => {
    expect(placesLabel(full)).toBe('Spaces, Home and reviews');
    expect(placesLabel({ ...full, sandbox: false })).toBe('Home and read-only reviews');
    expect(placesLabel({ ...full, sandbox: false, hostTools: false })).toBe('Read-only reviews');
    expect(placesLabel({ preToolHook: false, permissionCallback: false, sandbox: false })).toBe(
      'Nowhere yet',
    );
  });

  it('lists what it can’t do yet from its capabilities', () => {
    expect(agentGaps(full)).toEqual([]);
    expect(
      agentGaps({ preToolHook: false, permissionCallback: false, sandbox: false, estimatedUsage: true }),
    ).toEqual(['Doesn’t ask before every command', 'No sandbox: can’t run in spaces', 'Usage is estimated']);
    for (const gap of agentGaps({ ...full, sandbox: false, mcp: false, skills: false, fork: false }))
      expect(gap).not.toMatch(/;|undefined/);
  });

  it('says when an agent may run commands itself instead of through Strukt (D26.3)', () => {
    expect(agentGaps({ ...full, ownCommands: true })).toEqual([
      'May run commands itself, not through Strukt',
    ]);
  });
});

describe('pickerNote (D23.6)', () => {
  const caps = {
    preToolHook: false,
    permissionCallback: true,
    sandbox: false,
    hostTools: true,
    skills: false,
    estimatedUsage: true,
  };
  it('says why an agent can’t run in a place, and nothing more', () => {
    expect(pickerNote(caps, 'space')).toEqual({
      unavailable: "It has no sandbox, so it can't run in spaces.",
      gaps: [],
    });
  });
  it('lists the gaps from the same function the cards use where it can run', () => {
    expect(pickerNote(caps, 'home')).toEqual({
      unavailable: null,
      gaps: ['Usage is estimated', 'No skills'],
    });
    expect(agentGaps(caps)).toEqual(['No sandbox: can’t run in spaces', 'Usage is estimated', 'No skills']);
    expect(pickerNote({ ...caps, sandbox: true, skills: true, estimatedUsage: false }, 'space')).toEqual({
      unavailable: null,
      gaps: [],
    });
  });
});
