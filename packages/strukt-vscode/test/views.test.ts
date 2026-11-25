import { describe, expect, it, vi } from 'vitest';
import type { StruktChannel } from '../src/channel';
import type { RunState } from '../src/protocol';
import {
  agentLog,
  linkedPackages,
  runDescription,
  runView,
  workspaceDeps,
  workspaceGlobs,
} from '../src/views';
import { fakeVscode, type TreeItem } from './fake-vscode';

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('linked packages', () => {
  it('reads workspace dependencies and package folders', () => {
    expect(
      workspaceDeps({
        dependencies: { '@acme/core': 'workspace:*', react: '19.0.0' },
        devDependencies: { '@acme/ui': 'workspace:^' },
      }),
    ).toEqual(['@acme/core', '@acme/ui']);
    expect(workspaceDeps(null)).toEqual([]);
    expect(
      workspaceGlobs("packages:\n  - 'packages/*'\n  - apps/*\n  - '!apps/old'\nallowBuilds:\n  x: true\n"),
    ).toEqual(['packages/*', 'apps/*']);
  });

  it('lists the packages a monorepo app uses, browsable like folders', async () => {
    const vs = fakeVscode();
    const root = '/repo';
    vs.files.set(`${root}/pnpm-workspace.yaml`, "packages:\n  - 'apps/*'\n  - 'packages/*'\n");
    vs.files.set(
      `${root}/apps/web/package.json`,
      JSON.stringify({ dependencies: { '@acme/core': 'workspace:*' } }),
    );
    vs.files.set(`${root}/packages/core/package.json`, JSON.stringify({ name: '@acme/core' }));
    vs.files.set(`${root}/packages/core/src/money.ts`, 'x');
    vs.files.set(`${root}/packages/ui/package.json`, JSON.stringify({ name: '@acme/ui' }));
    linkedPackages(vs.api, `${root}/apps/web`);
    const tree = vs.trees.get('strukt.linkedPackages')!;
    await settle();
    await settle();
    // Shown only when the project uses workspace packages.
    expect(vs.executed).toContainEqual({ command: 'setContext', args: ['strukt.hasLinkedPackages', true] });
    const [core, ...rest] = (await tree.getChildren()) as { label: string; uri: { path: string } }[];
    expect(rest).toEqual([]);
    expect(core).toMatchObject({ label: '@acme/core', uri: { path: '/repo/packages/core' } });
    expect((tree.getTreeItem(core) as TreeItem).description).toBe('linked');
    const children = (await tree.getChildren(core)) as { label: string; dir: boolean }[];
    expect(children.map((c) => [c.label, c.dir])).toEqual([
      ['src', true],
      ['package.json', false],
    ]);
  });
});

describe('agent log', () => {
  it("lists the latest turn's steps from Strukt", async () => {
    const vs = fakeVscode();
    const entries = [
      { kind: 'you', text: 'Fix the price', agent: 'Claude' },
      { kind: 'tool', text: 'Edit price.ts', agent: 'Claude' },
    ];
    const channel = {
      request: vi.fn(async () => ({ entries })),
      onEvent: () => ({ dispose() {} }),
    } as unknown as StruktChannel;
    const d = agentLog(vs.api, channel, 60_000);
    await settle();
    const tree = vs.trees.get('strukt.agentLog')!;
    const items = ((await tree.getChildren()) as typeof entries).map((e) => tree.getTreeItem(e) as TreeItem);
    expect(items.map((i) => [i.label, i.description])).toEqual([
      ['Fix the price', 'you'],
      ['Edit price.ts', ''],
    ]);
    d.dispose();
  });
});

describe('run tab', () => {
  const state = (over: Partial<RunState>): RunState => ({
    state: 'idle',
    command: null,
    port: null,
    exitCode: null,
    lines: [],
    lastSeq: 0,
    ...over,
  });

  it('describes the run in one line', () => {
    expect(runDescription(state({}))).toBe('');
    expect(runDescription(state({ state: 'running', command: 'pnpm dev', port: 56000 }))).toBe(
      'pnpm dev on :56000, running',
    );
    expect(runDescription(state({ state: 'failed', command: 'pnpm dev', exitCode: 1 }))).toBe(
      'pnpm dev, exited with 1',
    );
  });

  it('shows the output, adds new lines and runs, stops and restarts through Strukt', async () => {
    const vs = fakeVscode();
    const calls: [string, unknown][] = [];
    const running = { state: 'running' as const, command: 'pnpm dev', port: 56000 };
    const replies: Record<string, RunState[]> = {
      'run.status': [
        state({ ...running, lines: [{ seq: 1, text: '$ pnpm dev' }], lastSeq: 1 }),
        state({ ...running, lines: [{ seq: 2, text: 'ready' }], lastSeq: 2 }),
        state({ ...running, lastSeq: 2 }),
      ],
      'run.stop': [
        state({ state: 'stopped', command: 'pnpm dev', lines: [{ seq: 3, text: 'Stopped.' }], lastSeq: 3 }),
      ],
    };
    const channel = {
      request: vi.fn(async (method: string, params: unknown) => {
        calls.push([method, params]);
        const list = replies[method]!;
        return list.length > 1 ? list.shift() : list[0];
      }),
      onEvent: () => ({ dispose() {} }),
    } as unknown as StruktChannel;
    const d = runView(vs.api, channel, { running: 5, idle: 60_000 });
    await settle();
    const tree = vs.trees.get('strukt.run')!;
    expect(vs.treeViews.get('strukt.run')?.description).toBe('pnpm dev on :56000, running');
    expect(vs.executed).toContainEqual({ command: 'setContext', args: ['strukt.runState', 'running'] });
    await new Promise((r) => setTimeout(r, 30));
    const labels = async () =>
      ((await tree.getChildren()) as { text: string }[]).map((l) => (tree.getTreeItem(l) as TreeItem).label);
    expect(await labels()).toEqual(['$ pnpm dev', 'ready']);
    // Only new lines are asked for.
    expect(calls[1]).toEqual(['run.status', { afterSeq: 1 }]);
    await vs.run('strukt.runStop');
    expect(await labels()).toEqual(['Stopped.']);
    expect(vs.executed).toContainEqual({ command: 'setContext', args: ['strukt.runState', 'stopped'] });
    d.dispose();
  });
});
