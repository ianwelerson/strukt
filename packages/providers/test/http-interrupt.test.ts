import { CallInterruptedError, createInterrupts } from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { requestJson, setHttpCallRecorder, setNetworkWatch, type CallEnd, type CallRecorder } from '../src';

afterEach(() => {
  setNetworkWatch(undefined);
  setHttpCallRecorder(undefined);
});

describe('provider requests across a sleep (F-006)', () => {
  it('stop at once when the Mac sleeps, recorded as interrupted, not as a failure', async () => {
    const hub = createInterrupts();
    const reports: string[] = [];
    setNetworkWatch({
      offline: () => false,
      report: (o) => reports.push(o),
      interrupted: () => hub.signal(),
    });
    const ends: CallEnd[] = [];
    const recorder: CallRecorder = {
      start: () => ({ id: 'c', firstByte: () => {}, end: (e) => ends.push(e) }),
    };
    setHttpCallRecorder(recorder);
    const hanging = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    const pending = requestJson({
      url: 'https://tracker.example.test/x',
      service: 'Tracker',
      fetch: hanging,
    });
    hub.interrupt('sleep');
    await expect(pending).rejects.toBeInstanceOf(CallInterruptedError);
    expect(ends).toEqual([expect.objectContaining({ outcome: 'interrupted' })]);
    expect(reports).toEqual([]);
  });
});
