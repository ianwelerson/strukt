// Building with AI, without an AI: a stand-in agent calls Strukt's builder tools through the same
// socket the MCP bridge uses. Covers the launch (prompt and MCP config), survey and sampling under
// the read-only rule, a plan with a field the rows don't have going back to the agent, the plan
// card's three answers, and the file and confirmed calls after Build it. No tokens are spent.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

/** The mock project the tests run against (plugins/orca/testing/acme-shop). */
const FIXTURE = new URL('../../testing/acme-shop', import.meta.url).pathname;

const tmp = mkdtempSync(join(tmpdir(), 'sd-ai-'));
/** This file's own data folder, set right before its worker starts (test files share one process). */
const DATA = join(tmp, 'data');
const ROOT = join(tmp, 'acme-shop');
cpSync(FIXTURE, ROOT, { recursive: true, filter: (p) => !p.includes('/.git/') && !p.endsWith('/.git') });
rmSync(join(ROOT, '.strukt', 'dashboards'), { recursive: true, force: true });

function ask(socket: string, session: string, req: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const c = createConnection(socket);
    let buf = '';
    c.on('connect', () => c.write(`${JSON.stringify({ ...req, sessionId: session })}\n`));
    c.on('data', (d) => (buf += d));
    c.on('end', () => {
      const m = JSON.parse(buf) as { ok: boolean; result?: unknown; error?: string };
      if (m.ok) resolve(m.result);
      else reject(new Error(m.error));
    });
    c.on('error', reject);
  });
}

const SPEC = {
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  sources: {
    deploys: {
      server: 'acme-ops',
      tool: 'list_deploys',
      read: { from: 'structured', path: '$.rows' },
      link: 'url',
    },
  },
  widgets: [
    {
      id: 'deploys-count',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 2,
      data: { source: 'deploys', reduce: { op: 'count', as: 'value' } },
      props: { label: 'Recent deploys' },
    },
  ],
};

test('building a dashboard with AI shows a checked plan and saves only what you build', async () => {
  const host = mockHost({
    capabilities: [
      'workspace:read',
      'workspace:write',
      'storage:own',
      'secrets:own',
      'agent:launch',
      'agent:read',
      'terminal:send',
    ],
    results: {
      'project.list': {
        projects: [{ id: 'acme', name: 'acme-shop', kind: 'git', hostId: 'local', path: ROOT }],
        truncated: false,
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-acme',
            kind: 'folder',
            name: 'acme-shop',
            projectId: 'acme',
            path: ROOT,
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'workspace.open': { opened: true },
      'editor.open': { opened: true },
      'agent.launch': { terminalId: 't-1' },
      'terminal.close': { closed: true },
      'terminal.focus': { focused: true },
    },
  });
  process.env.STRUKT_ORCA_DATA = DATA;
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), {
    host,
    hooks: ['agent.launch.before'],
  });
  // The repo's server is new to this Mac: it runs only after you read its command and allow it.
  await worker.request('conn.check', { projectId: 'acme', id: 'acme-ops', allow: true });
  try {
    // Start: the agent opens in the project's workspace with what you asked for and the connections.
    await assert.rejects(
      worker.request('ai.start', { projectId: 'acme', goal: '  ', agent: 'claude', dashboardId: null }),
      /Say what the dashboard should show/,
    );
    const { sessionId } = await worker.request('ai.start', {
      projectId: 'acme',
      goal: 'Recent deploys',
      agent: 'claude',
      dashboardId: null,
    });
    const launch = host.callsOf('agent.launch')[0] as { workspaceId: string; agent: string; prompt: string };
    assert.equal(launch.workspaceId, 'ws-acme');
    assert.equal(launch.prompt, undefined, 'the task goes on the command line, not through Orca');

    // The hook gives that launch, and only that one, the builder's MCP server.
    // Orca's hook names a folder workspace as <projectId>::<folder>, not its list id: it still matches.
    const d = await worker.hooks.fire('agent.launch.before', {
      agent: 'claude',
      workspaceId: `acme::${ROOT}`,
      workspaceKind: 'folder',
      command: 'claude',
      env: {},
    });
    assert.equal(d.kind, 'continue');
    const command = d.kind === 'continue' ? d.event.command : '';
    assert.match(command, /Recent deploys/, "the task is on the agent's command line");
    assert.match(
      command,
      /^claude '[^]*Recent deploys[^]*' --mcp-config '/,
      'the task comes right after the program, before any flag',
    );
    assert.match(command, /acme-ops/);
    assert.equal(
      d.kind === 'continue' ? d.event.env.STRUKT_TASK : '',
      'dashboards',
      'marked as the dashboard’s agent, so a workflow doesn’t count its turns',
    );
    const file = command.match(/--mcp-config '([^']+)'/)?.[1] ?? '';
    const server = (
      JSON.parse(readFileSync(file, 'utf8')) as {
        mcpServers: Record<string, { env: Record<string, string> }>;
      }
    ).mcpServers['strukt-dashboards']!;
    assert.equal(server.env.STRUKT_DASH_SESSION, sessionId);
    const again = await worker.hooks.fire('agent.launch.before', {
      agent: 'claude',
      workspaceId: 'ws-acme',
      workspaceKind: 'folder',
      command: 'claude',
      env: {},
    });
    assert.ok(
      again.kind !== 'continue' || !again.event.command.includes('strukt-dashboards'),
      'a later launch gets nothing',
    );

    // The agent asks you something in its terminal (a question picker reads as waiting): the
    // page says so, and stops saying it once the agent works again.
    const needs = async () => (await worker.request('ai.get', { sessionId })).session?.needsYou;
    for (const [state, want] of [
      ['working', false],
      ['waiting', true],
      ['working', false],
      ['blocked', true],
    ] as const) {
      await worker.emit('agent.status.changed', {
        workspaceId: 'ws-acme',
        paneKey: 'p',
        terminalId: 't-1',
        state,
        receivedAt: Date.now(),
      });
      assert.equal(await needs(), want, `${state} → needs you ${want}`);
    }
    await worker.emit('agent.status.changed', {
      workspaceId: 'ws-acme',
      paneKey: 'p',
      terminalId: 't-1',
      state: 'working',
      receivedAt: Date.now(),
    });

    const sock = server.env.STRUKT_DASH_SOCKET!;
    const call = (name: string, args: Record<string, unknown> = {}) =>
      ask(sock, sessionId, { op: 'call', name, args });
    const tools = (await ask(sock, sessionId, { op: 'tools' })) as { tools: { name: string }[] };
    assert.deepEqual(
      tools.tools.map((t) => t.name),
      [
        'dashboardBuilder_current',
        'dashboardBuilder_catalog',
        'dashboardBuilder_survey',
        'dashboardBuilder_sample',
        'dashboardBuilder_preview',
        'dashboardBuilder_previewChange',
        'dashboardBuilder_build',
        'dashboardBuilder_change',
      ],
    );

    // Survey and sample: read-only tools only. The unmarked support_queue is never sampled.
    const survey = (await call('dashboardBuilder_survey', { servers: [{ server: 'acme-ops' }] })) as {
      servers: { groups: { tools: { tool: string; rows?: number }[] }[] }[];
    };
    const surveyed = survey.servers[0]!.groups.flatMap((g) => g.tools);
    assert.ok((surveyed.find((t) => t.tool === 'list_deploys')?.rows ?? 0) > 0, 'list_deploys was sampled');
    assert.equal(
      surveyed.find((t) => t.tool === 'support_queue')?.rows,
      undefined,
      'the unmarked tool was not sampled',
    );
    const refused = (await call('dashboardBuilder_sample', {
      source: { server: 'acme-ops', tool: 'support_queue', read: { from: 'structured', path: '$' } },
    })) as { refused: boolean; unmarked: boolean };
    assert.deepEqual([refused.refused, refused.unmarked], [true, true]);

    // A widget naming a field the rows don't have goes back to the agent; you never see it.
    const bad = {
      ...SPEC,
      widgets: [
        {
          ...SPEC.widgets[0]!,
          data: { source: 'deploys', reduce: { op: 'sum', field: 'no_such_field', as: 'value' } },
        },
      ],
    };
    await assert.rejects(call('dashboardBuilder_build', { spec: bad }), /no_such_field/);
    assert.equal((await worker.request('ai.get', { sessionId })).session?.status, 'working');

    // A good plan: the card shows the dashboard on sampled rows and waits. Change the plan sends your note back.
    const waiting = call('dashboardBuilder_build', { spec: SPEC });
    const plan = async () => {
      for (let i = 0; i < 50; i++) {
        const s = (await worker.request('ai.get', { sessionId })).session;
        if (s?.status === 'plan') return s;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('no plan card');
    };
    const card = await plan();
    if (process.env.AI_DUMP)
      (await import('node:fs')).writeFileSync(process.env.AI_DUMP, JSON.stringify(card));
    assert.equal(card.plan?.preview.results['deploys-count']?.rows[0]?.value, 18);
    assert.equal(existsSync(join(ROOT, '.strukt/dashboards/deploys.json')), false, 'nothing saved yet');
    await worker.request('ai.decide', { sessionId, decision: 'change', note: 'Call it Shipping' });
    const changed = (await waiting) as { built: boolean; userWantsChanges: string };
    assert.deepEqual([changed.built, changed.userWantsChanges], [false, 'Call it Shipping']);

    // A revised plan keeps what you didn't ask to remove: dropping the widget or its label goes back to the agent.
    assert.deepEqual(
      ((await call('dashboardBuilder_current')) as { lastPlan: { id: string } }).lastPlan.id,
      'deploys',
    );
    const swapped = { ...SPEC, title: 'Shipping', widgets: [{ ...SPEC.widgets[0]!, id: 'deploys-total' }] };
    await assert.rejects(
      call('dashboardBuilder_build', { spec: swapped }),
      /removes things the user didn’t ask to remove: the widget deploys-count/,
    );
    await assert.rejects(
      call('dashboardBuilder_build', { spec: swapped, removalsAskedFor: 'replace the count widget' }),
      /isn’t in what the user wrote/,
    );

    // Build it: saved in Strukt's layout, its read-only call confirmed so it refreshes on its own.
    const building = call('dashboardBuilder_build', { spec: { ...SPEC, title: 'Shipping' } });
    await plan();

    // The page offers what the survey found beside the plan: each extra chart drawn on its own
    // sampled rows, and the data no chart shows. Your picks change the plan without the agent.
    let page = (await worker.request('ai.get', { sessionId })).session!;
    assert.ok(page.picks.length > 0, 'More charts come from the survey');
    assert.ok(
      page.picks.every((p) => p.id !== 'v-deploys'),
      'a chart of data the plan already shows is not offered again',
    );
    for (let i = 0; i < 80 && !page.picks.some((p) => p.result); i++) {
      await new Promise((r) => setTimeout(r, 100));
      page = (await worker.request('ai.get', { sessionId })).session!;
    }
    const pick = page.picks.find((p) => p.result);
    assert.ok(pick, 'an extra chart is drawn on sampled rows');
    const added = await worker.request('ai.edit', { sessionId, remove: [], add: [pick!.id] });
    assert.deepEqual(added, { ok: true, message: null });
    page = (await worker.request('ai.get', { sessionId })).session!;
    assert.equal(page.plan?.preview.spec.widgets.length, 2, 'the chart joins the plan');
    assert.ok(!page.picks.some((p) => p.id === pick!.id), 'and leaves More charts');
    const emptied = await worker.request('ai.edit', {
      sessionId,
      remove: page.plan!.preview.spec.widgets.map((w) => w.id),
      add: [],
    });
    assert.equal(emptied.ok, false, 'a plan keeps at least one chart');

    await worker.request('ai.decide', { sessionId, decision: 'build' });
    const built = (await building) as { built: boolean; approved: string[]; path: string };
    assert.equal(built.built, true);
    assert.ok(built.approved.includes('deploys'));
    const saved = JSON.parse(readFileSync(join(ROOT, '.strukt/dashboards/deploys.json'), 'utf8')) as {
      title: string;
      widgets: unknown[];
    };
    assert.equal(saved.title, 'Shipping');
    assert.equal(saved.widgets.length, 2, 'Build it saves the plan as you left it');
    const view = await worker.request('dash.view', {
      text: readFileSync(join(ROOT, '.strukt/dashboards/deploys.json'), 'utf8'),
    });
    assert.equal(view.pending.length, 0, 'no call waits for you');
    assert.equal((await worker.request('ai.get', { sessionId })).session?.status, 'built');
    await assert.rejects(call('dashboardBuilder_catalog'), /closed this build|Stop here/);

    // Change with AI on the saved dashboard: it reads the dashboard as it is, and a removal needs your words.
    const ch = (
      await worker.request('ai.start', {
        projectId: 'acme',
        goal: 'Add a failures count. Drop the count tile',
        agent: 'claude',
        dashboardId: 'deploys',
      })
    ).sessionId;
    const chCall = (name: string, args: Record<string, unknown> = {}) =>
      ask(sock, ch, { op: 'call', name, args });
    assert.equal(
      ((await chCall('dashboardBuilder_current')) as { dashboard: { title: string } }).dashboard.title,
      'Shipping',
    );
    const fails = {
      id: 'fails',
      type: 'stat',
      x: 3,
      y: 0,
      w: 3,
      h: 2,
      data: { source: 'deploys', reduce: { op: 'count', as: 'value' } },
      props: { label: 'Failures' },
    };
    await assert.rejects(
      chCall('dashboardBuilder_change', { dashboardId: 'deploys', add: [fails], remove: ['deploys-count'] }),
      /the widget deploys-count \("Recent deploys"\)/,
    );
    const asking = chCall('dashboardBuilder_change', {
      dashboardId: 'deploys',
      add: [fails],
      remove: ['deploys-count'],
      removalsAskedFor: 'drop the count tile',
    });
    for (
      let i = 0;
      i < 50 && (await worker.request('ai.get', { sessionId: ch })).session?.status !== 'plan';
      i++
    )
      await new Promise((r) => setTimeout(r, 100));
    const shown = (await worker.request('ai.get', { sessionId: ch })).session;
    assert.deepEqual(shown?.removes, {
      items: ['the widget deploys-count ("Recent deploys")'],
      asked: 'drop the count tile',
    });
    await worker.request('ai.decide', { sessionId: ch, decision: 'dismiss' });
    await asking;
    assert.equal(
      JSON.parse(readFileSync(join(ROOT, '.strukt/dashboards/deploys.json'), 'utf8')).widgets.length,
      2,
      'cancelled: the file is unchanged',
    );

    // Cancel: a second build ends at once, nothing saved, and the terminal opened for it closes.
    const second = (
      await worker.request('ai.start', {
        projectId: 'acme',
        goal: 'Failures',
        agent: 'claude',
        dashboardId: null,
      })
    ).sessionId;
    await worker.request('ai.decide', { sessionId: second, decision: 'dismiss' });
    const over = (await worker.request('ai.get', { sessionId: second })).session;
    assert.equal(over?.status, 'closed');
    assert.equal(over?.history.at(-1)?.text, 'You cancelled it. Nothing was saved.');
    await new Promise((r) => setTimeout(r, 1700));
    assert.ok(host.callsOf('terminal.close').length >= 1, "the agent's terminal closes");
    assert.ok(
      !(await worker.request('ai.list')).sessions.some((x) => x.id === second),
      'it leaves the panel',
    );
  } finally {
    await worker.deactivate();
  }
});
