import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { stopTrackedGroups, trackGroup } from './groups';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('process groups the engine started', () => {
  it('are stopped when the engine exits, children included', async () => {
    const child = spawn('/bin/sh', ['-c', 'sleep 30 & sleep 30'], { detached: true, stdio: 'ignore' });
    trackGroup(child);
    const exited = new Promise((r) => child.once('exit', r));
    expect(alive(child.pid!)).toBe(true);
    stopTrackedGroups();
    await exited;
    expect(alive(child.pid!)).toBe(false);
  });
});
