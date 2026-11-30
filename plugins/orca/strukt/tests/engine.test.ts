// The engine without Orca: The queue starts a workspace, agents get Strukt's markers and tools,
// the workflow moves Scope → Build on your approval, and the push gate is installed.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing';

const base = mkdtempSync(join(tmpdir(), 'so-'));
/** This file's data folder, set right before its worker starts (test files share one process). */
const DATA = join(base, 'data');
const repo = join(base, 'repo');
const wt = join(base, 'wt');
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
mkdirSync(join(repo, '.strukt'), { recursive: true });
git(repo, 'init', '-q', '-b', 'main');
writeFileSync(join(repo, 'a.txt'), 'a\n');
writeFileSync(join(repo, '.strukt/project.json'), JSON.stringify({ commands: { checks: 'true' } }));
git(repo, 'add', '-A');
git(repo, '-c', 'user.name=t', '-c', 'user.email=t@e.invalid', 'commit', '-qm', 'init');
git(repo, 'worktree', 'add', '-q', '-b', 'fix-flaky-upload', wt);

const PROJECT = 'proj-1';
const WS = 'ws-1';

test('The queue starts a workspace, tags its agent and follows its phases', async () => {
  /** The workspace in focus in Orca, for the host's rule on typing into terminals. */
  let focused = WS;
  const host = mockHost({
    capabilities: [
      'workspace:read',
      'workspace:write',
      'workspace:create',
      'agent:read',
      'agent:launch',
      'terminal:send',
      'notifications:show',
      'storage:own',
      'settings:own',
    ],
    settings: { featureMemory: false },
    results: {
      'project.list': {
        projects: [{ id: PROJECT, name: 'demo', kind: 'git', hostId: 'local', path: repo }],
        truncated: false,
      },
      'workspace.list': {
        workspaces: [
          {
            id: WS,
            kind: 'worktree',
            name: 'fix-flaky-upload',
            projectId: PROJECT,
            path: wt,
            branch: 'fix-flaky-upload',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'workspace.create': { workspaceId: WS, terminalId: 't-1' },
      // Orca types only into a terminal of the workspace in focus, and opening one focuses it.
      'workspace.readContext': () => ({
        workspaceId: focused,
        branch: 'fix-flaky-upload',
        displayName: 'fix-flaky-upload',
        terminals: [],
      }),
      'workspace.open': (p: { workspaceId: string }) => {
        focused = p.workspaceId;
        return { opened: true };
      },
      'terminal.sendText': () => {
        if (focused !== WS) throw hostError('action_failed', 'terminal is outside the active worktree');
        return { accepted: true };
      },
      'statusBar.update': { ok: true },
      'notifications.show': { shown: true },
    },
  });
  process.env.STRUKT_ORCA_DATA = DATA;
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), {
    host,
    events: ['agent.status.changed', 'workspace.created', 'workspace.removed'],
    commands: ['strukt.openBoard', 'strukt.startNext', 'strukt.toggleQueue'],
    hooks: ['agent.launch.before', 'workspace.create.after'],
  });

  // A brief you paused is skipped: the queue doesn't start it until you resume it.
  const paused = await worker.request('queue.addBrief', {
    title: 'Later',
    projectId: PROJECT,
    instructions: '',
    agent: 'none',
    startOption: 'start',
    runMode: 'normal',
    workflowId: 'free-form',
    estimate: null,
    dependsOn: [],
  });
  await worker.request('queue.setHeld', { id: paused.id, held: true });
  await worker.command('strukt.startNext');
  assert.equal(host.callsOf('workspace.create').length, 0, 'a paused brief is not started');
  assert.equal((await worker.request('queue.list')).rows.find((r) => r.id === paused.id)?.held, true);
  await worker.request('queue.remove', { id: paused.id });

  // A brief in the queue starts as a workspace with its first phase's instructions.
  await worker.request('queue.addBrief', {
    title: 'Fix the flaky upload test',
    projectId: PROJECT,
    instructions: 'The upload test fails one run in ten.',
    agent: 'claude',
    startOption: 'start',
    runMode: 'normal',
    workflowId: 'ship-draft-pr',
    estimate: null,
    dependsOn: [],
  });
  try {
    const res = await worker.command('strukt.startNext');
    if (!host.callsOf('workspace.create').length)
      throw new Error(`no start: ${String(res)}\n${worker.logs.join('\n')}`);
    const create = host.callsOf('workspace.create')[0] as {
      projectId: string;
      name: string;
      agent: string;
      prompt: string;
    };
    assert.equal(create.projectId, PROJECT);
    assert.equal(create.name, 'fix-the-flaky-upload-test');
    assert.equal(create.agent, 'claude');
    assert.match(create.prompt, /Strukt phase: Scope/);

    // Orca launches the agent: it gets the space marker, Strukt's MCP tools and the turn gate.
    const d = await worker.hooks.fire('agent.launch.before', {
      agent: 'claude',
      workspaceId: WS,
      workspaceKind: 'worktree',
      command: 'claude',
      env: {},
    });
    assert.equal(d.kind, 'continue');
    if (d.kind === 'continue') {
      assert.equal(d.event.env.STRUKT_SPACE_ID, WS);
      assert.match(d.event.command, /--mcp-config '.*mcp\.json' --settings '.*settings\.json'/);
    }

    // Before any planning turn there is no plan to approve.
    const before = await worker.request('space.current');
    assert.deepEqual(before.space?.actions, [], 'no plan to approve before the agent planned');
    assert.ok(!before.needsYou.some((n) => n.kind === 'approve_plan'));

    // A planning turn ends: the plan waits for you, then the approval moves to Build.
    await worker.emit('agent.status.changed', {
      workspaceId: WS,
      paneKey: 'p',
      terminalId: 't-1',
      state: 'working',
      receivedAt: Date.now(),
    });
    await worker.emit('agent.status.changed', {
      workspaceId: WS,
      paneKey: 'p',
      terminalId: 't-1',
      state: 'done',
      receivedAt: Date.now(),
    });
    let cur = await worker.request('space.current');
    assert.equal(cur.space?.phases.find((p) => p.status === 'current')?.name, 'Scope');
    assert.deepEqual(cur.space?.actions, ['approve_plan']);
    assert.ok(cur.needsYou.some((n) => n.kind === 'approve_plan'));
    await worker.request('space.action', { workspaceId: WS, action: 'approve_plan' });
    cur = await worker.request('space.current');
    assert.equal(cur.space?.phases.find((p) => p.status === 'current')?.name, 'Build');
    const sent = host.callsOf('terminal.sendText').map((c) => (c as { text: string }).text);
    assert.ok(
      sent.some((t) => t.includes('the plan is approved')),
      'the agent is told',
    );

    // Right after the approval nothing waits on you: the agent hasn't had its Build turn yet.
    cur = await worker.request('space.current');
    assert.deepEqual(cur.space?.actions, [], 'no false alarm before the Build turn');
    // A Build turn that ends with nothing committed: the agent stopped, often to ask you.
    for (const state of ['working', 'done'] as const)
      await worker.emit('agent.status.changed', {
        workspaceId: WS,
        paneKey: 'p',
        terminalId: 't-1',
        state,
        receivedAt: Date.now(),
      });
    cur = await worker.request('space.current');
    assert.deepEqual(cur.space?.actions, ['open_workspace']);
    assert.match(cur.space?.next ?? '', /agent stopped without changes/);
    assert.ok(cur.needsYou.some((n) => n.workspaceId === WS && n.id.endsWith('open_workspace')));

    // The space's worktree has Strukt's push gate, and the repo's own hooks still run.
    assert.match(git(wt, 'config', '--worktree', '--get', 'core.hooksPath'), /hooks$/);
    const common = git(wt, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    writeFileSync(join(common, 'hooks', 'pre-commit'), '#!/bin/sh\necho "repo hook says no" >&2\nexit 1\n');
    chmodSync(join(common, 'hooks', 'pre-commit'), 0o755);
    writeFileSync(join(wt, 'hooked.txt'), 'x');
    git(wt, 'add', 'hooked.txt');
    assert.throws(
      () =>
        execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-qm', 'x'], {
          cwd: wt,
          stdio: 'pipe',
        }),
      /repo hook says no/,
    );
    rmSync(join(common, 'hooks', 'pre-commit'));
    git(wt, 'reset', '-q', 'hooked.txt');
    rmSync(join(wt, 'hooked.txt'));

    // Change workflow: from Ship as draft PR (in Build) to Free-form, which has no phases; then
    // back, where it starts again at Scope, and the agent is told.
    const toFree = await worker.request('space.changeWorkflow', { workspaceId: WS, workflowId: 'free-form' });
    assert.deepEqual(toFree, { workflow: 'Free-form', phase: null, kept: false });
    const back = await worker.request('space.changeWorkflow', {
      workspaceId: WS,
      workflowId: 'ship-draft-pr',
    });
    assert.equal(back.phase, 'Scope');
    cur = await worker.request('space.current');
    assert.equal(cur.space?.workflow?.id, 'ship-draft-pr');
    assert.equal(cur.space?.phases.find((p) => p.status === 'current')?.name, 'Scope');
    const told = host.callsOf('terminal.sendText').map((c) => (c as { text: string }).text);
    assert.ok(
      told.some((t) => t.includes('now follows Ship as draft PR')),
      'the agent is told about the new workflow',
    );

    // With another workspace in focus, Orca refuses to type into this one. The message waits,
    // the workspace asks you to open it, and opening it delivers the message.
    focused = 'ws-elsewhere';
    await worker.request('space.changeWorkflow', { workspaceId: WS, workflowId: 'free-form' });
    await worker.request('space.changeWorkflow', { workspaceId: WS, workflowId: 'ship-draft-pr' });
    cur = await worker.request('space.current');
    assert.ok(
      cur.needsYou.some((n) => n.workspaceId === WS && n.id.endsWith('open_workspace')),
      'the message waits for the workspace to open, in Needs you',
    );
    const sentBefore = host.callsOf('terminal.sendText').length;
    await worker.request('space.action', { workspaceId: WS, action: 'open_workspace' });
    assert.equal(focused, WS, 'Open the workspace focuses it');
    const after = host.callsOf('terminal.sendText').map((c) => (c as { text: string }).text);
    assert.ok(
      after.length > sentBefore && after.at(-1)!.includes('now follows Ship as draft PR'),
      'then it goes',
    );
    cur = await worker.request('space.current');
    assert.ok(!cur.needsYou.some((n) => n.id.endsWith('open_workspace')), 'and nothing waits any more');

    // A project default: workspaces made in Orca follow it. It's kept where the Strukt app reads
    // it, `strukt["workflow.default"]` in the repo's .strukt/project.json.
    await worker.request('space.setProjectWorkflow', { projectId: PROJECT, workflowId: 'free-form' });
    const wfs = await worker.request('space.workflows', { projectId: PROJECT });
    assert.equal(wfs.projectDefault, 'free-form');
    const projectFile = JSON.parse(readFileSync(join(repo, '.strukt', 'project.json'), 'utf8')) as {
      strukt?: Record<string, unknown>;
    };
    assert.equal(projectFile.strukt?.['workflow.default'], 'free-form');

    // Large takes two work slots while its agent works.
    await worker.request('space.setOptions', { workspaceId: WS, large: true });
    await worker.emit('agent.status.changed', {
      workspaceId: WS,
      paneKey: 'p',
      terminalId: 't-1',
      state: 'working',
      receivedAt: Date.now(),
    });
    const mem = await worker.request('engine.memory');
    assert.equal(mem.slots.used, 2);

    // Sizes: guessed from the brief when none is given, yours once you pick one, back to the guess on null.
    const add = (title: string, instructions = '', dependsOn: unknown[] = []) =>
      worker.request('queue.addBrief', {
        title,
        projectId: PROJECT,
        instructions,
        agent: 'none',
        startOption: 'start',
        runMode: 'normal',
        workflowId: 'free-form',
        estimate: null,
        dependsOn: dependsOn as never,
      });
    const row = async (id: string) => (await worker.request('queue.list')).rows.find((r) => r.id === id)!;
    const small = await add('Fix a typo in the empty state label');
    const big = await add(
      'Migrate every screen to the new router',
      '- move the routes\n- update the links\n- port the guards\n- fix the tests\n- remove the old router\n- update the docs',
    );
    assert.equal((await row(small.id)).estimate, 1);
    assert.equal((await row(big.id)).estimate, 5);
    assert.equal((await row(big.id)).estimateBy, 'auto');
    assert.match((await row(big.id)).estimateWhy, /Guessed Large/);
    await worker.request('queue.setEstimate', { id: big.id, estimate: 3 });
    assert.equal((await row(big.id)).estimate, 3);
    assert.equal((await row(big.id)).estimateBy, 'you');
    await worker.request('queue.setEstimate', { id: big.id, estimate: null });
    assert.equal((await row(big.id)).estimate, 5);

    // Dependencies: a brief waits for another until that one is merged, and for a followed
    // workspace until it's ready for review. Steps follow the chain. A loop is refused.
    await worker.request('queue.setDependsOn', {
      id: big.id,
      dependsOn: [
        { ref: small.id, when: 'merged' },
        { ref: WS, when: 'ready_for_review' },
      ],
    });
    const bigRow = await row(big.id);
    assert.equal(bigRow.stage, 1);
    assert.deepEqual(
      bigRow.dependsOn.map((d) => [d.when, d.state]),
      [
        ['merged', 'queued'],
        ['ready_for_review', 'working'],
      ],
    );
    assert.equal(bigRow.waitingOn.length, 2);
    await assert.rejects(
      worker.request('queue.setDependsOn', {
        id: small.id,
        dependsOn: [{ ref: big.id, when: 'handed_off' }],
      }),
      /loop/,
    );
    await assert.rejects(
      worker.request('queue.setDependsOn', {
        id: small.id,
        dependsOn: [{ ref: small.id, when: 'handed_off' }],
      }),
      /itself/,
    );
    const third = await add('Write the release notes', '', [{ ref: big.id, when: 'handed_off' }]);
    assert.equal((await row(third.id)).stage, 2);

    // Per project: at its limit, a ready brief waits and says why, kept in Strukt's project.json key.
    await worker.request('queue.setHeld', { id: big.id, held: true });
    await worker.request('queue.setHeld', { id: third.id, held: true });
    await worker.request('engine.setProjectCap', { projectId: PROJECT, cap: 1 });
    const capFile = JSON.parse(readFileSync(join(repo, '.strukt', 'project.json'), 'utf8')) as {
      strukt?: Record<string, unknown>;
    };
    assert.equal(capFile.strukt?.['queue.slots.perProject'], 1);
    assert.equal(capFile.strukt?.['workflow.default'], 'free-form', 'other settings are kept');
    const memCap = await worker.request('engine.memory');
    assert.deepEqual(
      memCap.projects.map((p) => [p.cap, p.working]),
      [[1, 1]],
    );
    const createsBefore = host.callsOf('workspace.create').length;
    await worker.command('strukt.startNext');
    assert.equal(host.callsOf('workspace.create').length, createsBefore, 'the project is at its limit');
    assert.match((await worker.request('queue.list')).heldBy ?? '', /at most 1 at once/);
    await worker.request('engine.setProjectCap', { projectId: PROJECT, cap: 0 });

    // Sub-agents: Claude's PreToolUse hook asks the engine. Three at once by default, the fourth
    // waits; one ending frees its place. The hook is in the settings Claude gets at launch.
    const { createConnection } = await import('node:net');
    const sock = join(base, 'data', 'strukt', 'engine.sock');
    const ask = (req: Record<string, unknown>) =>
      new Promise<{ ok: boolean; result: { allow?: boolean; reason?: string } }>((resolve, reject) => {
        const c = createConnection(sock);
        let buf = '';
        c.on('connect', () => c.write(`${JSON.stringify({ ...req, spaceId: WS })}\n`));
        c.on('data', (x) => (buf += x));
        c.on('end', () => resolve(JSON.parse(buf)));
        c.on('error', reject);
      });
    for (const n of [1, 2, 3])
      assert.equal((await ask({ op: 'subagent.start', toolUseId: `t${n}` })).result.allow, true);
    const fourth = await ask({ op: 'subagent.start', toolUseId: 't4' });
    assert.equal(fourth.result.allow, false);
    assert.match(fourth.result.reason ?? '', /3 sub-agents already run here/);
    await ask({ op: 'subagent.end', toolUseId: 't1' });
    assert.equal((await ask({ op: 'subagent.start', toolUseId: 't5' })).result.allow, true);
    const settingsFile =
      (d.kind === 'continue' ? d.event.command : '').match(/--settings '([^']+)'/)?.[1] ?? '';
    const claudeSettings = JSON.parse(readFileSync(settingsFile, 'utf8')) as {
      hooks: Record<string, { matcher?: string }[]>;
    };
    assert.equal(claudeSettings.hooks.PreToolUse?.[0]?.matcher, 'Task|Agent');
    assert.equal(
      (
        JSON.parse(readFileSync(join(repo, '.strukt', 'project.json'), 'utf8')) as {
          strukt?: Record<string, unknown>;
        }
      ).strukt?.['queue.slots.perProject'],
      undefined,
    );
  } finally {
    await worker.deactivate();
  }
});
