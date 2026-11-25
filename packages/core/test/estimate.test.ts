import { describe, expect, it } from 'vitest';
import { guessSize, sizeName } from '../src';

describe('guessSize', () => {
  it('calls a short tweak Small', () => {
    expect(guessSize('Fix the typo on the pricing page', 'The word is spelled wrong.').estimate).toBe(1);
  });

  it('calls a refactor across many files Large, and says why', () => {
    const g = guessSize(
      'Refactor the billing module',
      'Move every service to the new client.\n- a.ts\n- b.ts\n- c.ts\n- src/d.ts\n- src/e.ts\n- src/f.ts',
    );
    expect(g.estimate).toBe(5);
    expect(g.why).toMatch(/^Guessed Large: .*“refactor”/);
  });

  it('calls a few steps Medium', () => {
    expect(guessSize('Add a filter', '1. Add the field\n2. Wire it\n3. Test it').estimate).toBe(3);
  });

  it('names sizes on any scale', () => {
    expect([sizeName(null), sizeName(1), sizeName(2), sizeName(8)]).toEqual([
      null,
      'Small',
      'Medium',
      'Large',
    ]);
  });
});
