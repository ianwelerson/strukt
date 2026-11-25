import { describe, expect, it } from 'vitest';
import { homeVitals } from './vitals';

describe('Home vitals', () => {
  it('turns the governor’s share of free memory into a percent', () => {
    const v = homeVitals({
      memory: { free: 0.374, level: 'ok' } as never,
      slots: { used: 1, capacity: 4, mode: 'auto' } as never,
    });
    expect(v.memory).toEqual({ freePct: 37, level: 'ok' });
    expect(v.slots).toEqual({ used: 1, capacity: 4, mode: 'auto' });
  });
});
