import { describe, expect, it } from 'vitest';
import { ignoreCancellations, isCancellation } from './cancel';

function canceled(): Error {
  const e = new Error('Canceled');
  e.name = 'Canceled';
  return e;
}

describe('cancelled workbench calls', () => {
  it('knows the workbench cancellation error and nothing else', () => {
    expect(isCancellation(canceled())).toBe(true);
    expect(isCancellation(new Error('Canceled'))).toBe(false);
    expect(isCancellation(Object.assign(new Error('timed out'), { name: 'Canceled' }))).toBe(false);
    expect(isCancellation('Canceled')).toBe(false);
    expect(isCancellation(undefined)).toBe(false);
  });

  it('drops only cancellations from the unhandled rejections', () => {
    let listener: ((e: { reason: unknown; preventDefault: () => void }) => void) | undefined;
    ignoreCancellations({ addEventListener: ((_: string, l: typeof listener) => (listener = l)) as never });
    const fire = (reason: unknown) => {
      let prevented = false;
      listener!({ reason, preventDefault: () => (prevented = true) });
      return prevented;
    };
    expect(fire(canceled())).toBe(true);
    expect(fire(new Error('boom'))).toBe(false);
  });
});
