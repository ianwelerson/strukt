// Every phase of Ship as draft PR runs in Orca: the code review by a read-only check agent, the
// PR's description, the preview check and visual match by a check agent in Orca's browser, the
// PR's evidence and the wrap-up. And an agent another Strukt plugin starts in a followed
// workspace (a dashboard's Change with AI) never counts as the workflow's agent.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

const base = mkdtempSync(join(tmpdir(), 'sp-'));
const DATA = join(base, 'data');
const repo = join(base, 'repo');
const wt = join(base, 'wt');
const git = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e.invalid', ...a], {
    cwd,
    encoding: 'utf8',
  }).trim();
mkdirSync(join(repo, '.strukt'), { recursive: true });
git(repo, 'init', '-q', '-b', 'main');
writeFileSync(join(repo, 'a.txt'), 'a\n');
writeFileSync(
  join(repo, '.strukt/project.json'),
  JSON.stringify({
    project: { commands: { checks: 'true' } },
    strukt: { 'verify.previewUrl': 'http://localhost:5173', 'verify.reference': 'design/home.png' },
  }),
);
git(repo, 'add', '-A');
git(repo, 'commit', '-qm', 'init');
git(repo, 'worktree', 'add', '-q', '-b', 'new-header', wt);
mkdirSync(join(wt, 'src'), { recursive: true });
writeFileSync(join(wt, 'src/Header.tsx'), 'export const Header = () => null;\n');
git(wt, 'add', '-A');
git(wt, 'commit', '-qm', 'feat: new header');

// The GitHub CLI: its PR comes from a file the test writes, its comments go to a log.
const PR_FILE = join(base, 'pr.json');
const GH_LOG = join(base, 'gh.log');
const gh = join(base, 'gh');
writeFileSync(PR_FILE, '[]');
writeFileSync(
  gh,
  `#!/bin/sh\nif [ "$1" = pr ] && [ "$2" = list ]; then cat '${PR_FILE}'; exit 0; fi\necho "$@" >> '${GH_LOG}'\n`,
);
chmodSync(gh, 0o755);
const setPr = (body: string) =>
  writeFileSync(
    PR_FILE,
    JSON.stringify([{ number: 7, url: 'https://github.com/o/r/pull/7', state: 'OPEN', isDraft: true, body }]),
  );

const PROJECT = 'proj-1';
const WS = 'ws-1';

test('every phase of Ship as draft PR runs, and other plugins’ agents don’t count', async () => {
  process.env.STRUKT_ORCA_DATA = DATA;
  process.env.STRUKT_ORCA_GH = gh;
  process.env.STRUKT_ORCA_PR_CACHE_MS = '0';
  process.env.STRUKT_ORCA_STEP_CACHE_MS = '0';
  let launches = 0;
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
    settings: { featureMemory: false, featureQueue: false },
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
            name: 'new-header',
            projectId: PROJECT,
            path: wt,
            branch: 'new-header',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'agents.list': { agents: [] },
      'workspace.readContext': () => ({
        workspaceId: WS,
        branch: 'new-header',
        displayName: 'new-header',
        terminals: [],
      }),
      'workspace.open': { opened: true },
      'agent.launch': () => ({ terminalId: `term_chk-${++launches}` }),
      'terminal.close': { closed: true },
      'terminal.focus': { focused: true },
      'terminal.sendText': { accepted: true },
      'statusBar.update': { ok: true },
      'notifications.show': { shown: true },
    },
  });
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), {
    host,
    events: ['agent.status.changed', 'workspace.created', 'workspace.removed'],
    commands: ['strukt.openBoard', 'strukt.startNext', 'strukt.toggleQueue'],
    hooks: ['agent.launch.before', 'workspace.create.after'],
  });
  const { createConnection } = await import('node:net');
  const sock = join(DATA, 'strukt', 'engine.sock');
  const ask = (req: Record<string, unknown>) =>
    new Promise<{ ok: boolean; result: unknown; error?: string }>((resolve, reject) => {
      const c = createConnection(sock);
      let buf = '';
      c.on('connect', () => c.write(`${JSON.stringify({ spaceId: WS, ...req })}\n`));
      c.on('data', (x) => (buf += x));
      c.on('end', () => resolve(JSON.parse(buf)));
      c.on('error', reject);
    });
  const status = (terminalId: string, state: 'working' | 'blocked' | 'waiting' | 'done') =>
    worker.emit('agent.status.changed', {
      workspaceId: WS,
      paneKey: terminalId,
      terminalId,
      state,
      receivedAt: Date.now(),
    });
  const tick = () => worker.command('strukt.startNext');
  const view = async () => (await worker.request('space.current')).space!;
  const phase = async () => (await view()).phases.find((p) => p.status === 'current')?.name;
  const gate = async (id: string) => (await view()).requirements.find((g) => g.requirement === id);
  const sent = () => host.callsOf('terminal.sendText').map((c) => (c as { text: string }).text);
  /** The check agent Orca starts: the launch hook makes it read only with its task. */
  const launchCheck = async (n: number, workspaceId = WS) => {
    const d = await worker.hooks.fire('agent.launch.before', {
      agent: 'claude',
      workspaceId,
      workspaceKind: 'worktree',
      terminalId: `term_chk-${n}`,
      command: 'claude --dangerously-skip-permissions',
      env: {},
    });
    assert.equal(d.kind, 'continue');
    return d.kind === 'continue' ? d.event : null;
  };

  try {
    await worker.request('space.track', { workspaceId: WS, workflowId: 'ship-draft-pr' });
    // The workspace's own agent.
    const own = await worker.hooks.fire('agent.launch.before', {
      agent: 'claude',
      workspaceId: WS,
      workspaceKind: 'worktree',
      terminalId: 'term_main',
      command: 'claude',
      env: {},
    });
    assert.equal(own.kind, 'continue');

    // A dashboard's Change with AI agent in the same workspace: it says so through its helpers
    // (the turn gate here), and its turn doesn't make a plan to approve.
    await ask({ op: 'turn.may', terminal: 'term_dash-1', task: 'dashboards' });
    await status('term_dash-1', 'working');
    await status('term_dash-1', 'done');
    assert.deepEqual((await view()).actions, [], 'the dashboard agent’s turn is not the workflow’s');
    // When Dashboards' hook ran first, Strukt's sees its mark at launch.
    await worker.hooks.fire('agent.launch.before', {
      agent: 'claude',
      workspaceId: WS,
      workspaceKind: 'worktree',
      terminalId: 'term_dash-2',
      command: 'claude',
      env: { STRUKT_TASK: 'dashboards' },
    });
    await status('term_dash-2', 'working');
    await status('term_dash-2', 'done');
    assert.deepEqual((await view()).actions, []);

    // The workspace's own agent plans: then the plan waits for you.
    await status('term_main', 'working');
    await status('term_main', 'done');
    assert.deepEqual((await view()).actions, ['approve_plan']);
    await worker.request('space.action', { workspaceId: WS, action: 'approve_plan' });
    await tick();
    // Build is done (one commit, nothing left), so Inspect starts its review agent on its own.
    assert.equal(await phase(), 'Inspect');
    assert.equal(launches, 1, 'the review agent was started');
    assert.equal((host.callsOf('agent.launch')[0] as { agent: string }).agent, 'claude');
    assert.equal((await gate('review'))?.status, 'running');

    const ev = await launchCheck(1);
    assert.ok(ev);
    assert.equal(ev!.env.STRUKT_TASK, 'check');
    const checkId = ev!.env.STRUKT_CHECK_ID!;
    assert.match(checkId, /^chk_/);
    assert.match(ev!.command, /^claude '.*You review a change on a branch/s, 'its task comes first');
    assert.match(ev!.command, /--disallowedTools Edit Write MultiEdit NotebookEdit/);
    const settings = JSON.parse(readFileSync(ev!.command.match(/--settings '([^']+)'/)![1]!, 'utf8')) as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
    };
    assert.match(settings.hooks.PreToolUse[0]!.hooks[0]!.command, /check-guard\.mjs/);
    assert.ok(!/turn-gate/.test(JSON.stringify(settings)), 'no turn gate for a check');
    // The check agent's own turns are the check's, not the workflow's.
    await status('term_chk-1', 'working');
    assert.notEqual((await view()).agentState, 'working');

    // It reports two findings: they go to the workspace's agent, and the review waits.
    const r1 = await ask({
      op: 'tool.strukt_report_check',
      checkId,
      args: {
        summary: 'Mostly fine.',
        findings: [
          {
            title: 'Header has no landmark',
            file: 'src/Header.tsx',
            line: 1,
            severity: 'med',
            detail: 'Use <header>.',
          },
        ],
      },
    });
    assert.equal(r1.ok, true, r1.error);
    await tick();
    let g = await gate('review');
    assert.equal(g?.status, 'waiting');
    assert.match(g?.reason ?? '', /1 open finding: Header has no landmark/);
    assert.ok(
      sent().some(
        (t) => t.includes('the review found these') && t.includes('F1 (med) Header has no landmark'),
      ),
    );
    assert.equal(
      (await ask({ op: 'tool.strukt_report_check', checkId, args: {} })).result,
      'Strukt already has this report. Stop here.',
    );

    // The agent fixes it in a new commit: the review runs again on it, and passes.
    writeFileSync(join(wt, 'src/Header.tsx'), 'export const Header = () => <header />;\n');
    git(wt, 'commit', '-qam', 'fix: header landmark');
    await tick();
    assert.equal(launches, 2, 'a second review for the new commit');
    const ev2 = await launchCheck(2);
    await ask({
      op: 'tool.strukt_report_check',
      checkId: ev2!.env.STRUKT_CHECK_ID,
      args: { summary: 'Good.', findings: [] },
    });
    await tick();
    assert.equal(await phase(), 'Open PR');

    // Open PR: the checks, then the commits, then the PR itself.
    await worker.request('space.action', { workspaceId: WS, action: 'run_checks' });
    for (let i = 0; i < 50 && (await gate('local_checks'))?.status !== 'passed'; i++)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal((await gate('local_checks'))?.status, 'passed');
    assert.deepEqual((await view()).actions, ['approve_one_commit']);
    await worker.request('space.action', { workspaceId: WS, action: 'approve_one_commit' });
    let v = await view();
    assert.match(v.next, /Open the draft PR/);
    assert.deepEqual(v.actions, ['agent_opens_pr', 'finish_phase']);
    await worker.request('space.action', { workspaceId: WS, action: 'agent_opens_pr' });
    assert.ok(sent().at(-1)!.includes('gh pr create --draft'));
    // Until the PR shows up, the card says the agent is on it and doesn't offer to ask again.
    v = await view();
    assert.match(v.next, /The agent is opening the draft PR/);
    assert.deepEqual(v.actions, ['finish_phase']);

    // The PR opens without How to test: the agent is asked once to fix its description.
    setPr('Adds the new header.');
    await tick();
    assert.equal((await gate('explanation'))?.status, 'failed');
    const asked = sent().filter((t) => t.includes('How to test')).length;
    await tick();
    assert.equal(sent().filter((t) => t.includes('How to test')).length, asked, 'asked once');
    setPr('Adds the new header, with a landmark.\n\n## How to test\n\nOpen the home page.');
    await tick();
    assert.equal(await phase(), 'Confirm');

    // Confirm: the preview agent opens the preview and compares it with the design.
    assert.equal(launches, 3, 'the preview agent was started');
    // Orca's hook may name the workspace by its project and path.
    const ev3 = await launchCheck(3, `${PROJECT}::${wt}`);
    assert.match(ev3!.command, /http:\/\/localhost:5173/);
    assert.match(ev3!.command, /375×812/);
    const evidence = ev3!.env.STRUKT_EVIDENCE_DIR!;
    assert.ok(existsSync(evidence), 'the evidence folder is ready');
    await ask({
      op: 'tool.strukt_report_check',
      checkId: ev3!.env.STRUKT_CHECK_ID,
      args: {
        preview: {
          ok: true,
          problems: [],
          screenshots: [{ size: '375x812', path: join(evidence, '375x812.png') }],
        },
        visual: { ok: false, differences: ['The header is taller than the design.'] },
      },
    });
    await tick();
    assert.equal((await gate('preview'))?.status, 'passed');
    g = await gate('visual_match');
    assert.equal(g?.status, 'failed');
    assert.match(g?.reason ?? '', /taller than the design/);
    await worker.request('space.action', { workspaceId: WS, action: 'approve_visual' });
    g = await gate('pr_evidence');
    assert.equal(g?.status, 'waiting');
    assert.match(g?.reason ?? '', /Add the screenshots to PR #7/);
    await worker.request('space.action', { workspaceId: WS, action: 'confirm_evidence' });
    await tick();
    // Wrap up: no ticket, so nothing to post, and the workflow is done.
    v = await view();
    assert.equal(
      v.phases.every((p) => p.status === 'done' || p.status === 'skipped'),
      true,
      JSON.stringify(v.phases),
    );
  } finally {
    await worker.deactivate();
  }
});

test('the check guard lets a check agent only read', async () => {
  process.env.STRUKT_EVIDENCE_DIR = '/tmp/strukt-evidence';
  const { commandProblem } = (await import('../mcp/check-guard.mjs' as string)) as {
    commandProblem: (c: string) => string | null;
  };
  for (const ok of [
    'git diff abc..def',
    'git log --oneline -5 | head -3',
    'rg -n Header src 2>/dev/null',
    'orca screenshot --page p1',
    'cp /tmp/shot.png /tmp/strukt-evidence/375x812.png',
  ])
    assert.equal(commandProblem(ok), null, ok);
  for (const no of [
    'git commit -am x',
    'git push',
    'rm -rf src',
    'echo x > src/a.ts',
    'npm install',
    'sed -i s/a/b/ f',
    'find . -delete',
    'cp /tmp/a src/a.ts',
    'echo $(cat ~/.ssh/id_rsa)',
    'orca worktree rm x',
    'curl -X POST http://x',
  ])
    assert.ok(commandProblem(no), no);
});
