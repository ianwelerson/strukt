// text-pattern in a page's worker reads a result exactly as the core's vm runner does.
import { matchPattern } from '@strukt/core/dashboards/pattern';
import { describe, expect, it } from 'vitest';
import { runPatternInWorker } from '../src/pattern-worker';
import { threadWorkers } from './helpers';

const cases: [string, string][] = [
  ['- delivered: 1204\n- bounced: 12\nnoise\n- opened: 640', '^- (?<metric>\\w+): (?<value>[\\d.]+)$'],
  ['nothing', '^(?<v>\\d+)$'],
  ['a=1 b=2 c=', '(?<k>\\w)=(?<v>\\d*)'],
  ['', '(?<v>x)?'],
  ['ok', '(?<v>[)'],
];

describe('the worker pattern runner', () => {
  for (const [text, pattern] of cases)
    it(`matches the vm runner: ${JSON.stringify(pattern)}`, async () => {
      expect(await runPatternInWorker(text, pattern, { host: threadWorkers })).toEqual(
        matchPattern(text, pattern),
      );
    });

  it('keeps at most 1,000 rows and says there were more', async () => {
    const text = Array.from({ length: 1200 }, (_v, i) => `n${i}`).join('\n');
    const out = await runPatternInWorker(text, '^n(?<v>\\d+)$', { host: threadWorkers });
    expect(out).toEqual(matchPattern(text, '^n(?<v>\\d+)$'));
    expect(out.ok && out.rows.length).toBe(1000);
    expect(out.ok && out.truncated).toBe(true);
  });

  it('stops a pattern that takes too long, with the same words', async () => {
    const text = `${'a'.repeat(40)}!`;
    const out = await runPatternInWorker(text, '^(?<v>(a+)+)$', { host: threadWorkers, timeoutMs: 50 });
    expect(out).toEqual({ ok: false, error: 'The pattern took too long over the result.' });
    expect(matchPattern(text, '^(?<v>(a+)+)$', 50)).toEqual(out);
  });

  it('says the pattern could not run when no worker starts', async () => {
    const host = {
      createWorker: () => {
        throw new Error('no workers');
      },
    };
    expect(await runPatternInWorker('x', '(?<v>x)', { host })).toEqual({
      ok: false,
      error: 'The pattern could not run over the result.',
    });
  });
});
