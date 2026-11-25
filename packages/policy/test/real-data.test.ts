import { parseRequestRules } from '@strukt/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { guardTool, initBash, realDataInCommand, type PolicyContext } from '../src';

const rules = parseRequestRules('POST /api/billing/*\nDELETE /api/users/*');
const ctx: PolicyContext = {
  mode: 'space',
  spaceRoot: '/tmp/space',
  branch: 'feat-x',
  struktHome: '/tmp/strukt-home',
  checksPassed: false,
  realData: rules,
  realpath: (p) => p,
};

beforeAll(async () => {
  await initBash();
});

describe('requests that create real data', () => {
  it('finds the method a command sends with', () => {
    expect(realDataInCommand('curl -X POST https://api.example/api/billing/charge', rules)?.text).toBe(
      'POST /api/billing/*',
    );
    expect(realDataInCommand("curl -d '{}' https://api.example/api/billing/charge", rules)).toBeDefined();
    expect(realDataInCommand('http DELETE https://api.example/api/users/7', rules)).toBeDefined();
    expect(realDataInCommand('wget --method=DELETE https://api.example/api/users/7', rules)).toBeDefined();
    // Reading isn't creating.
    expect(realDataInCommand('curl https://api.example/api/billing/charge', rules)).toBeUndefined();
  });

  it('refuses them for the agent, in commands and in tool calls', () => {
    const d = guardTool('Bash', { command: 'curl -X POST http://127.0.0.1:3000/api/billing/charge' }, ctx);
    expect(d).toMatchObject({ verdict: 'deny', rule: 'real-data' });
    expect(d.reason).toMatch(/creates real data \(POST \/api\/billing\/\*\)/);
    expect(
      guardTool('mcp__devtools__fetch', { url: 'http://127.0.0.1:3000/api/users/1', method: 'DELETE' }, ctx),
    ).toMatchObject({ verdict: 'deny', rule: 'real-data' });
    // Without a list nothing changes.
    expect(
      guardTool('Bash', { command: 'curl -X POST http://127.0.0.1/api/billing/x' }, { ...ctx, realData: [] })
        .rule,
    ).not.toBe('real-data');
  });
});
