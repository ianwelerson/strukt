import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { nativeProcessSource, scanProcesses } from '../src';

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
});

describe.runIf(process.platform === 'darwin')('scanning real processes', () => {
  it("finds a space's agent and the tool its shell runs, from the env marker", async () => {
    // This test process plays the engine; the child plays an agent that runs a tool in a shell.
    const agent = spawn(
      process.execPath,
      [
        '-e',
        `require('child_process').spawn('/bin/sh', ['-c', "eval 'sleep 30'"], { stdio: 'ignore' });
         setInterval(() => {}, 1000);`,
      ],
      { env: { ...process.env, STRUKT_SPACE_ID: 'spc_scan_test' }, stdio: 'ignore' },
    );
    children.push(agent);
    let groups: ReturnType<typeof scanProcesses>['groups'] = [];
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 50));
      groups = scanProcesses(nativeProcessSource(), process.pid, Date.now()).groups.filter(
        (g) => g.spaceId === 'spc_scan_test',
      );
      if (groups.some((g) => g.kind === 'tool')) break;
    }
    try {
      const a = groups.find((g) => g.kind === 'agent');
      expect(a?.rootPid).toBe(agent.pid);
      expect(a?.protected).toBe(true);
      const tool = groups.find((g) => g.kind === 'tool');
      expect(tool?.label).toBe('sleep 30');
      expect(tool?.protected).toBe(false);
      expect(tool?.processes.length).toBeGreaterThanOrEqual(1);
    } finally {
      // Its tool children were started by our own child: stop them by the pids we just found.
      for (const g of groups)
        for (const p of g.processes) if (p.pid !== agent.pid) process.kill(p.pid, 'SIGKILL');
    }
  });
});
