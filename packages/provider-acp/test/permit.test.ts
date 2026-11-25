/** D26.2: an ACP agent's permission requests and modes, as Strukt's permit and modes. */
import type { ToolPermit } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import { classifyMode, commandText, decidePermission, permitCallOf, modeFor, optionFor } from '../src/permit';
import { diffOf, lineChanges, mapUpdate, newTurn, turnUsage } from '../src/map';

const OPTIONS = [
  { optionId: 'a-always', name: 'Always', kind: 'allow_always' as const },
  { optionId: 'a-once', name: 'Once', kind: 'allow_once' as const },
  { optionId: 'r-once', name: 'No', kind: 'reject_once' as const },
];
const signal = new AbortController().signal;
const permit = (decision: 'allow' | 'deny' | 'ask', allow = true): ToolPermit & { asked: number } => {
  const g = {
    asked: 0,
    check: () => (decision === 'allow' ? { decision } : ({ decision, reason: 'Because.' } as const)),
    approve: async () => {
      g.asked++;
      return { allow };
    },
    ask: async () => null,
  };
  return g;
};

describe('modes', () => {
  it('sorts agents’ modes into read-only, ask, auto and the one Strukt never picks', () => {
    expect(classifyMode({ id: 'default', name: 'Default' })).toBe('ask');
    expect(classifyMode({ id: 'plan', name: 'Plan mode' })).toBe('read-only');
    expect(classifyMode({ id: 'read-only', name: 'Read Only' })).toBe('read-only');
    expect(classifyMode({ id: 'acceptEdits', name: 'Accept edits' })).toBe('auto');
    expect(classifyMode({ id: 'auto', name: 'Auto' })).toBe('auto');
    expect(classifyMode({ id: 'bypassPermissions', name: 'Bypass permissions' })).toBe('unrestricted');
    expect(classifyMode({ id: 'full-access', name: 'Full access' })).toBe('unrestricted');
    expect(classifyMode({ id: 'yolo', name: 'YOLO' })).toBe('unrestricted');
  });

  it('picks read-only or asking, and never the unrestricted one', () => {
    const modes = [
      { id: 'yolo', name: 'Yolo' },
      { id: 'default', name: 'Default' },
      { id: 'plan', name: 'Plan' },
      { id: 'acceptEdits', name: 'Accept edits' },
    ];
    expect(modeFor(modes, 'ask')?.id).toBe('default');
    expect(modeFor(modes, 'read-only')?.id).toBe('plan');
    expect(modeFor(modes, 'auto')?.id).toBe('acceptEdits');
    expect(modeFor([{ id: 'yolo', name: 'Yolo' }], 'ask')).toBeNull();
  });
});

describe('permission requests', () => {
  it('names calls the way the guard knows tools', () => {
    expect(
      permitCallOf({ toolCallId: '1', kind: 'execute', rawInput: { command: ['git', 'push', 'origin'] } }),
    ).toEqual({
      tool: 'Bash',
      input: { command: 'git push origin' },
      id: '1',
    });
    expect(permitCallOf({ toolCallId: '2', kind: 'read', locations: [{ path: '/w/a.ts' }] }).input).toEqual({
      file_path: '/w/a.ts',
    });
    expect(
      permitCallOf({
        toolCallId: '3',
        kind: 'edit',
        content: [{ type: 'diff', path: '/w/b.ts', newText: 'x' }],
      }),
    ).toMatchObject({
      tool: 'Edit',
      input: { file_path: '/w/b.ts' },
    });
    expect(commandText('bash', ['-lc', 'npm test && echo ok'])).toBe('npm test && echo ok');
    expect(commandText('ls', ['a b'])).toBe("ls 'a b'");
  });

  it('answers once, never always', async () => {
    expect(optionFor(OPTIONS, true)?.optionId).toBe('a-once');
    expect(optionFor(OPTIONS, false)?.optionId).toBe('r-once');
    const tc = { toolCallId: '1', kind: 'execute' as const, rawInput: { command: 'ls' } };
    const allowed: string[] = [];
    const r = await decidePermission(tc, OPTIONS, {
      permit: permit('allow'),
      readOnly: false,
      signal,
      onAllowed: (c) => allowed.push(String(c.input.command)),
    });
    expect(r).toEqual({ outcome: { outcome: 'selected', optionId: 'a-once' } });
    expect(allowed).toEqual(['ls']);
  });

  it('refuses on deny, asks on ask, and cancels when the turn stops', async () => {
    const tc = { toolCallId: '1', kind: 'execute' as const, rawInput: { command: 'rm -rf /' } };
    expect(await decidePermission(tc, OPTIONS, { permit: permit('deny'), readOnly: false, signal })).toEqual({
      outcome: { outcome: 'selected', optionId: 'r-once' },
    });
    const asking = permit('ask', false);
    expect(await decidePermission(tc, OPTIONS, { permit: asking, readOnly: false, signal })).toEqual({
      outcome: { outcome: 'selected', optionId: 'r-once' },
    });
    expect(asking.asked).toBe(1);
    const stopped = new AbortController();
    stopped.abort();
    expect(
      await decidePermission(tc, OPTIONS, {
        permit: permit('allow'),
        readOnly: false,
        signal: stopped.signal,
      }),
    ).toEqual({
      outcome: { outcome: 'cancelled' },
    });
  });

  it('never leaves a read-only session’s mode, and without a permit allows only reads', async () => {
    expect(
      await decidePermission({ toolCallId: '1', kind: 'switch_mode' }, OPTIONS, {
        permit: permit('allow'),
        readOnly: true,
        signal,
      }),
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'r-once' } });
    expect(
      await decidePermission({ toolCallId: '1', kind: 'read' }, OPTIONS, { readOnly: false, signal }),
    ).toMatchObject({
      outcome: { optionId: 'a-once' },
    });
    expect(
      await decidePermission({ toolCallId: '1', kind: 'execute' }, OPTIONS, { readOnly: false, signal }),
    ).toMatchObject({
      outcome: { optionId: 'r-once' },
    });
  });
});

describe('updates', () => {
  it('maps text, tool calls and their results, and counts an edit’s lines', () => {
    const turn = newTurn();
    expect(
      mapUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } }, turn),
    ).toEqual([{ type: 'delta', text: 'Hi' }]);
    const events = mapUpdate(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't',
        title: 'ls',
        kind: 'execute',
        status: 'completed',
        rawInput: { command: 'ls' },
        content: [{ type: 'content', content: { type: 'text', text: 'a.ts' } }],
      },
      turn,
    );
    expect(events).toEqual([
      { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_result', toolUseId: 't', ok: true, output: 'a.ts' },
    ]);
    // The same call finishing again shows nothing new.
    expect(
      mapUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' }, turn),
    ).toEqual([]);
    expect(lineChanges('a\nb\nc', 'a\nx\ny\nc')).toEqual({ added: 2, removed: 1 });
    expect(diffOf([{ type: 'diff', path: '/f', oldText: null, newText: 'one\ntwo' }])).toMatchObject({
      added: 2,
      removed: 0,
    });
  });

  it('uses the agent’s token counts, else an estimate', () => {
    expect(turnUsage({ inputTokens: 10, outputTokens: 5 }, 'x', 'y')).toEqual({
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
      estimated: false,
    });
    expect(turnUsage(null, 'abcdefgh', 'abcd').usage).toMatchObject({ input: 2, output: 1 });
  });
});
