import { describe, expect, it } from 'vitest';
import type { RunStatus, TerminalChunk, TerminalInfo } from '@strukt/api';
import { createListening } from './listening';

const runStatus = (over: Partial<RunStatus>): RunStatus => ({
  state: 'idle',
  command: null,
  port: null,
  pid: null,
  exitCode: null,
  startedAt: null,
  lines: [],
  lastSeq: 0,
  ...over,
});

const terminal = (id: string, pid: number): TerminalInfo => ({
  id,
  spaceId: 'spc_1',
  title: 'zsh',
  pid,
  running: null,
  startedAt: 0,
});

describe('createListening', () => {
  it("follows the Run command, terminals and the governor's processes to their sockets", async () => {
    const outputs: Record<string, string> = { t1: '\x1b[32mready\x1b[0m http://localhost:4321/\r\n' };
    const control = createListening({
      run: {
        status: () =>
          runStatus({
            state: 'running',
            pid: 100,
            lines: [{ seq: 1, text: '  Local: http://localhost:40000/' }],
          }),
      },
      ptys: {
        list: () => [terminal('t1', 200)],
        attach: (id: string, _from: number, listener: (c: TerminalChunk) => void) => {
          listener({ offset: 0, data: outputs[id] ?? '' });
          return () => {};
        },
      },
      portStart: () => 40000,
      processes: () => [
        { pid: 100, ppid: 1 },
        { pid: 101, ppid: 100 },
        { pid: 200, ppid: 1 },
        { pid: 201, ppid: 200 },
        { pid: 300, ppid: 1 },
        { pid: 999, ppid: 1 },
      ],
      governed: () => [300],
      listeners: async () => [
        { pid: 101, command: 'node', address: '*', port: 40000 },
        { pid: 201, command: 'node', address: '127.0.0.1', port: 4321 },
        { pid: 300, command: 'python3', address: '127.0.0.1', port: 8000 },
        { pid: 999, command: 'Other', address: '*', port: 7000 },
      ],
      now: () => 5,
    });
    const result = await control.listening('spc_1');
    expect(result.ports.map((p) => [p.port, p.pid, p.inBlock])).toEqual([
      [4321, 201, false],
      [8000, 300, false],
      [40000, 101, true],
    ]);
    expect(result.urls).toEqual([
      { url: 'http://localhost:40000', port: 40000, source: 'run', live: true },
      { url: 'http://localhost:4321', port: 4321, source: 'terminal', live: true },
    ]);
  });

  it('reads nothing but the port block when nothing of the space runs', async () => {
    let listed = false;
    const control = createListening({
      run: { status: () => runStatus({}) },
      ptys: null,
      portStart: () => 40010,
      processes: () => {
        listed = true;
        return [];
      },
      listeners: async () => [{ pid: 5, command: 'node', address: '*', port: 40012 }],
    });
    const result = await control.listening('spc_2');
    expect(listed).toBe(false);
    expect(result.ports).toMatchObject([{ port: 40012, inBlock: true }]);
    expect(result.urls).toEqual([]);
  });
});
