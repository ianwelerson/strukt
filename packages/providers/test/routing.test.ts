import { describe, expect, it } from 'vitest';
import { EFFORTS, type ModelInfo } from '../src/agent';
import { nearestEffort, routeModel, spaceWorkload, stepUp, WORKLOADS } from '../src/routing';

const m = (
  id: string,
  tier: ModelInfo['tier'],
  version = 5.5,
  extra: Partial<ModelInfo> = {},
): ModelInfo => ({
  id,
  label: id,
  efforts: EFFORTS,
  defaultEffort: 'medium',
  contextWindow: 1_000_000,
  ...(tier ? { tier } : {}),
  version,
  ...extra,
});

const small = m('s-5-5', 'small');
const balanced = m('b-5-5', 'balanced');
const frontier = m('f-5-5', 'frontier', 5.5, { default: true });
const flagship = m('x-5-2', 'flagship', 5.2);
const ALL = [frontier, balanced, small, flagship];

describe('routeModel', () => {
  it('starts each kind of work on its tier', () => {
    expect(routeModel('space', ALL)).toMatchObject({ model: 'f-5-5', effort: 'medium' });
    expect(routeModel('space_scoped', ALL)).toMatchObject({ model: 'b-5-5', effort: 'medium' });
    expect(routeModel('space_large', ALL)).toMatchObject({ model: 'x-5-2', effort: 'medium' });
    expect(routeModel('chat', ALL)).toMatchObject({ model: 'b-5-5' });
    expect(routeModel('review', ALL)).toMatchObject({ model: 'b-5-5' });
    expect(routeModel('subagent', ALL)).toMatchObject({ model: 's-5-5' });
    expect(routeModel('small', ALL)).toMatchObject({ model: 's-5-5' });
  });

  it('picks the newest model of a tier, so a new one slots in', () => {
    const newer = m('f-5-6', 'frontier', 5.6);
    expect(routeModel('space', [...ALL, newer])?.model).toBe('f-5-6');
  });

  it('without the planned tier, a smaller model thinks a level longer', () => {
    // No flagship: large work goes to the frontier model at high.
    expect(routeModel('space_large', [frontier, balanced, small])).toMatchObject({
      model: 'f-5-5',
      effort: 'high',
      planned: 'flagship',
      tier: 'frontier',
    });
  });

  it('without the planned tier, a bigger model thinks a level less', () => {
    expect(routeModel('small', [frontier, balanced])).toMatchObject({ model: 'b-5-5', effort: 'low' });
  });

  it('on a tie, takes the bigger tier', () => {
    expect(routeModel('chat', [small, frontier])?.model).toBe('f-5-5');
  });

  it('with no tiers known, uses the default model at the work’s effort', () => {
    const plain = [m('a', undefined), m('b', undefined, 0, { default: true })];
    expect(routeModel('space', plain)).toMatchObject({ model: 'b', effort: 'medium', tier: null });
    expect(routeModel('space', [])).toBeNull();
  });

  it('leaves effort out for a model that takes none', () => {
    const r = routeModel('space', [m('n', 'frontier', 1, { efforts: [] })]);
    expect(r).toMatchObject({ model: 'n' });
    expect(r?.effort).toBeUndefined();
  });

  it('routes every kind of work', () => {
    for (const w of WORKLOADS) expect(routeModel(w, ALL)).not.toBeNull();
  });
});

describe('stepUp', () => {
  it('raises effort first, up to high', () => {
    expect(stepUp({ model: 'f-5-5', effort: 'low' }, ALL)).toEqual({ model: 'f-5-5', effort: 'medium' });
    expect(stepUp({ model: 'f-5-5', effort: 'medium' }, ALL)).toEqual({ model: 'f-5-5', effort: 'high' });
  });

  it('past high, moves to the next tier at medium', () => {
    expect(stepUp({ model: 'f-5-5', effort: 'high' }, ALL)).toEqual({ model: 'x-5-2', effort: 'medium' });
    expect(stepUp({ model: 's-5-5', effort: 'xhigh' }, ALL)).toEqual({ model: 'b-5-5', effort: 'medium' });
  });

  it('stops at the top', () => {
    expect(stepUp({ model: 'x-5-2', effort: 'high' }, ALL)).toBeNull();
    expect(stepUp({ model: 'nope' }, ALL)).toBeNull();
  });
});

describe('spaceWorkload', () => {
  it('reads the item’s size', () => {
    expect(spaceWorkload(null)).toBe('space');
    expect(spaceWorkload({ estimate: 1 })).toBe('space_scoped');
    expect(spaceWorkload({ estimate: 3 })).toBe('space');
    expect(spaceWorkload({ estimate: 8 })).toBe('space_large');
    expect(spaceWorkload({ estimate: null, labels: ['Migration'] })).toBe('space_large');
    expect(spaceWorkload({ estimate: 0 })).toBe('space');
  });
});

describe('nearestEffort', () => {
  it('takes the closest level a model has', () => {
    expect(nearestEffort(m('a', 'small', 1, { efforts: ['low', 'high'] }), 'medium')).toBe('low');
    expect(nearestEffort(m('a', 'small', 1, { efforts: ['high', 'max'] }), 'xhigh')).toBe('high');
  });
});
