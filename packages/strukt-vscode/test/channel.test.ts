import { describe, expect, it, vi } from 'vitest';
import { createChannel } from '../src/channel';
import { EXT_EVENT, EXT_RESPONSE, isRelativePath, parseExtRequest, type ExtRequest } from '../src/protocol';

function transport() {
  const sent: ExtRequest[] = [];
  let deliver: (data: unknown) => void = () => {};
  return {
    sent,
    deliver: (data: unknown) => deliver(data),
    transport: {
      post: (m: ExtRequest) => sent.push(m),
      subscribe: (h: (d: unknown) => void) => {
        deliver = h;
        return () => {};
      },
    },
  };
}

describe('extension requests', () => {
  it('accepts known methods with exactly their params', () => {
    const ok = (method: string, params?: unknown) =>
      parseExtRequest({ type: 'strukt-ext-request', id: 1, method, params });
    expect(ok('changes.hunks')).toEqual({
      type: 'strukt-ext-request',
      id: 1,
      method: 'changes.hunks',
      params: {},
    });
    expect(ok('changes.hunks', { path: 'src/a.ts' })?.params).toEqual({ path: 'src/a.ts' });
    expect(ok('changes.keep', { hunkId: 'hnk_1' })).toBeTruthy();
    expect(ok('changes.revert', { hunkId: 'hnk_1' })).toBeTruthy();
    expect(ok('changes.turn', {})).toBeTruthy();
    expect(ok('changes.turnFile', { turnId: 'trn_1', path: 'a/b.ts', side: 'before' })).toBeTruthy();
    expect(ok('ai.draft', { text: 'Why?' })).toBeTruthy();
  });

  it('refuses unknown methods, extra params and paths outside the space', () => {
    const bad = (method: string, params?: unknown, id: unknown = 1) =>
      parseExtRequest({ type: 'strukt-ext-request', id, method, params });
    expect(bad('spaces.delete')).toBeUndefined();
    expect(bad('__proto__')).toBeUndefined();
    expect(bad('changes.keep', { hunkId: 'h', spaceId: 'other' })).toBeUndefined();
    expect(bad('changes.keep', { hunkId: '../x' })).toBeUndefined();
    expect(bad('changes.hunks', { path: '/etc/passwd' })).toBeUndefined();
    expect(bad('changes.hunks', { path: 'a/../../b' })).toBeUndefined();
    expect(bad('changes.turnFile', { turnId: 't', path: 'a', side: 'middle' })).toBeUndefined();
    expect(bad('ai.draft', { text: '   ' })).toBeUndefined();
    expect(bad('ai.draft', { text: 'x'.repeat(100_001) })).toBeUndefined();
    expect(bad('ai.draft', ['x'])).toBeUndefined();
    expect(bad('ai.draft', { text: 'hi' }, '1')).toBeUndefined();
    expect(parseExtRequest(null)).toBeUndefined();
    expect(parseExtRequest({ type: 'strukt-editor-hello' })).toBeUndefined();
  });

  it('knows a relative path', () => {
    expect(isRelativePath('src/a.ts')).toBe(true);
    for (const p of ['', '/a', 'a//b', './a', 'a/..', 'a\0b', 7]) expect(isRelativePath(p)).toBe(false);
  });
});

describe('channel', () => {
  it('matches answers to requests and passes events on', async () => {
    const t = transport();
    const channel = createChannel(t.transport);
    const events = vi.fn();
    channel.onEvent(events);
    const a = channel.request('ai.draft', { text: 'a' });
    const b = channel.request('changes.keep', { hunkId: 'h1' });
    expect(t.sent.map((m) => m.id)).toEqual([1, 2]);
    t.deliver({ type: EXT_RESPONSE, id: 2, error: 'That hunk is gone.' });
    t.deliver({ type: EXT_RESPONSE, id: 1, result: { drafted: true } });
    t.deliver({ type: EXT_RESPONSE, id: 99, result: 'stray' });
    await expect(a).resolves.toEqual({ drafted: true });
    await expect(b).rejects.toThrow('That hunk is gone.');
    t.deliver({ type: EXT_EVENT, event: 'changes' });
    expect(events).toHaveBeenCalledWith({ type: EXT_EVENT, event: 'changes' });
  });

  it('fails a request nobody answers', async () => {
    const t = transport();
    const channel = createChannel(t.transport, 10);
    await expect(channel.request('changes.hunks', {})).rejects.toThrow('did not answer');
  });
});
