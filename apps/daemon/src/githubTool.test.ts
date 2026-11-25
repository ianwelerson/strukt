import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GITHUB_MAX_OUTPUT, githubTool, type GhRunner } from './githubTool';

describe('the github tool', () => {
  let bin: string;
  beforeAll(() => {
    bin = mkdtempSync(path.join(tmpdir(), 'strukt-gh-'));
    writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, 'gh'), 0o755);
  });
  afterAll(() => rmSync(bin, { recursive: true, force: true }));

  const calls: { args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] = [];
  const fake =
    (out: { code?: number; stdout?: string; stderr?: string } = {}): GhRunner =>
    async (_command, args, { cwd, env }) => {
      calls.push({ args, cwd, env });
      return { code: out.code ?? 0, stdout: out.stdout ?? '', stderr: out.stderr ?? '' };
    };

  it('runs read-only gh as you, in the space, without prompts', async () => {
    const tool = githubTool(() => '/w/space', { env: { PATH: bin }, run: fake({ stdout: '#12 Fix it' }) });
    expect(tool.readOnly).toBe(true);
    const r = await tool.run({ args: ['pr', 'view', '12'] });
    expect(r).toEqual({ text: '#12 Fix it' });
    expect(calls.at(-1)).toMatchObject({ args: ['pr', 'view', '12'], cwd: '/w/space' });
    expect(calls.at(-1)!.env).toMatchObject({ GH_PROMPT_DISABLED: '1', NO_COLOR: '1' });
  });

  it('refuses what changes GitHub without running gh', async () => {
    const before = calls.length;
    const tool = githubTool(() => '/w/space', { env: { PATH: bin }, run: fake() });
    const r = await tool.run({ args: ['pr', 'merge', '12'] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Ask the user/);
    expect((await tool.run({ args: ['auth', 'token'] })).isError).toBe(true);
    expect((await tool.run({ args: 'pr list' } as never)).isError).toBe(true);
    expect(calls.length).toBe(before);
  });

  it("says when gh failed, isn't installed, or wrote too much", async () => {
    const failing = githubTool(() => '/w/space', {
      env: { PATH: bin },
      run: fake({ code: 1, stderr: 'no pull requests found' }),
    });
    expect(await failing.run({ args: ['pr', 'view'] })).toEqual({
      text: 'gh pr view failed (exit 1).\nno pull requests found',
      isError: true,
    });
    const missing = githubTool(() => '/w/space', { run: fake(), find: async () => null });
    expect((await missing.run({ args: ['pr', 'list'] })).text).toMatch(/isn't installed/);
    const big = githubTool(() => '/w/space', {
      env: { PATH: bin },
      run: fake({ stdout: 'x'.repeat(GITHUB_MAX_OUTPUT + 10) }),
    });
    expect((await big.run({ args: ['pr', 'list'] })).text).toMatch(/Cut at/);
    expect((await githubTool(() => null, { run: fake() }).run({ args: ['pr', 'list'] })).isError).toBe(true);
  });
});
