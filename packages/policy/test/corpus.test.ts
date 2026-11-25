import { beforeAll, describe, expect, it } from 'vitest';
import { guardBash, guardTool, initBash } from '../src';
import { ALLOW, ASK, CORPUS_CTX, DENY, TOOLS, type BashCase } from './corpus';

beforeAll(initBash);

const decide = (c: BashCase) => guardBash(c.script, { ...CORPUS_CTX, ...(c.mode ? { mode: c.mode } : {}) });

describe('policy corpus (D19.4)', () => {
  it.each(ALLOW.map((c) => [c.script, c] as const))('allows: %s', (_s, c) => {
    expect(decide(c).verdict).toBe('allow');
  });

  it.each(ASK.map((c) => [c.script, c] as const))('asks: %s', (_s, c) => {
    const d = decide(c);
    expect(d).toMatchObject({ verdict: 'ask', rule: 'allowlist' });
    expect(d.reason).toBeTruthy();
  });

  it.each(DENY.map((c) => [c.script, c] as const))('refuses: %s', (_s, c) => {
    const d = decide(c);
    expect(d).toMatchObject({ verdict: 'deny', rule: c.rule });
    expect(d.reason).toBeTruthy();
  });

  it.each(TOOLS.map((c) => [`${c.tool} ${JSON.stringify(c.input)}`, c] as const))('tool: %s', (_s, c) => {
    const d = guardTool(c.tool, c.input, CORPUS_CTX);
    expect(d.verdict).toBe(c.verdict);
    if (c.rule) expect(d.rule).toBe(c.rule);
  });
});
