import { describe, expect, it } from 'vitest';
import { entryOf } from './catalog';
import { buildInput, missing, startForm } from './form';
import { clip, formatValue } from './format';

describe('action forms', () => {
  it('fills fields from the selected row and asks only for the rest', () => {
    const entry = entryOf('spaces.rename');
    const form = startForm(entry, { spaceId: 'spc_1', projectId: 'prj_1' });
    expect(missing(form).map((f) => f.key)).toEqual(['title']);
    expect(() => buildInput(entry, form, true)).toThrow('Fill in title.');
    form.values.title = 'Checkout fix';
    expect(buildInput(entry, form, true)).toEqual({ spaceId: 'spc_1', title: 'Checkout fix' });
  });

  it('types values by field and sets confirmed only from your confirmation', () => {
    const post = entryOf('codeReview.post');
    const form = startForm(post, { codeReviewId: 'cr_1' });
    expect(form.fields.some((f) => f.key === 'confirmed')).toBe(false);
    form.values.event = 'approve';
    expect(buildInput(post, form, true)).toMatchObject({ codeReviewId: 'cr_1', confirmed: true });
    form.values.event = 'merge';
    expect(() => buildInput(post, form, true)).toThrow(/event is one of/);

    const slots = entryOf('governor.setSlots');
    const s = startForm(slots, {});
    s.values.ceiling = '3';
    s.values.paused = 'yes';
    expect(buildInput(slots, s, true)).toEqual({ ceiling: 3, paused: true });
  });

  it('prints results as short lines', () => {
    expect(formatValue({ a: 1, list: ['x', { b: null }], empty: [] })).toEqual([
      'a: 1',
      'list:',
      '  - x',
      '  - b: —',
      'empty: (none)',
    ]);
    expect(clip('a long\nline', 6)).toBe('a lon…');
  });
});
