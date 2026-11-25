/**
 * Home's context across the product (brief 8.1), on the fake agent: which router tools Home gets
 * with each optional feature on and off, reading a space's chat and a dashboard's latest rows
 * through its read tools, and a scripted "What do I need to work on today?" turn that answers
 * from Work, a connected tracker and the PRs waiting for review. No tokens are spent and nothing
 * reaches a real service.
 */
import { createDashboards, memorySpecSource, type McpCaller } from '@strukt/core';
import { createHome, featureOf, routerTools, toolNameOf, type RouterProcedure } from '@strukt/home';
import { ProviderRegistry, type AgentEvent, type HostTool } from '@strukt/providers';
import {
  createFakeCodeHost,
  createFakeProvider,
  createFakeTracker,
  type FakeScript,
} from '@strukt/providers/testing';
import { FEATURES, type FeatureId } from '@strukt/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

const OPTIONAL: FeatureId[] = FEATURES.map((f) => f.id).filter((id) => id !== 'home');

/** Home's router tools with only `off` turned off. */
function toolsWith(off: FeatureId | null): HostTool[] {
  return routerTools(listProcedures() as RouterProcedure[], {
    call: async () => null,
    confirm: async () => ({ actionId: 'x' }),
    features: (id) => id !== off,
  });
}

describe("Home's tools per optional feature", () => {
  const all = toolsWith(null).map((t) => t.name);

  it.each(OPTIONAL)('leaves out every tool of %s while it is off, and has them while it is on', (id) => {
    const owned = listProcedures()
      .filter((p) => featureOf(p.path) === id && p.kind !== 'subscription' && p.meta?.tier !== 'never')
      .map((p) => toolNameOf(p.path));
    // Every optional feature owns at least one tool Home could call.
    expect(owned.length, `${id} owns no Home tool`).toBeGreaterThan(0);
    for (const name of owned) expect(all).toContain(name);
    const without = toolsWith(id).map((t) => t.name);
    for (const name of owned) expect(without).not.toContain(name);
    // Turning one feature off takes out its tools only.
    expect(all.filter((n) => !without.includes(n)).sort()).toEqual([...owned].sort());
  });

  it('never gives Home a `never` procedure or a subscription', () => {
    const never = listProcedures()
      .filter((p) => p.meta?.tier === 'never' || p.kind === 'subscription')
      .map((p) => toolNameOf(p.path));
    expect(never.length).toBeGreaterThan(0);
    for (const name of never) expect(all).not.toContain(name);
  });

  it('reads space chats and dashboards with read tools that run at once', () => {
    const byName = new Map(toolsWith(null).map((t) => [t.name, t]));
    for (const name of [
      'ai_timeline',
      'chapters_list',
      'chapters_search',
      'dashboards_list',
      'dashboards_get',
    ])
      expect(byName.get(name)?.readOnly, name).toBe(true);
  });
});

// ----- Home on the fake agent, over the API -----

type Step = { tool: string; args: Record<string, unknown> };

/** Runs a host tool the way a real provider would, and yields its events. */
async function* useTool(tools: readonly HostTool[], step: Step, n: number) {
  const id = `tu-${n}`;
  yield { type: 'tool_use', id, name: `mcp__strukt__${step.tool}`, input: step.args } as AgentEvent;
  const t = tools.find((x) => x.name === step.tool);
  const out = t ? await t.run(step.args) : { text: `no tool ${step.tool}`, isError: true };
  yield { type: 'tool_result', toolUseId: id, ok: !out.isError, output: out.text } as AgentEvent;
  return out;
}

/** What Home's script does for a message: the tools it calls, then its answer from their results. */
let homePlan: (said: string) => { steps: Step[]; answer: (outputs: string[]) => string } = () => ({
  steps: [],
  answer: () => 'ok',
});

const script: FakeScript = async function* ({ message, session }) {
  // A space's session answers plainly; Home follows the plan.
  if (session.options.env?.STRUKT_PROCESS !== 'home') {
    yield { type: 'text', text: `The space answered: ${message.text}` };
    return;
  }
  const tools = session.options.hostTools?.tools ?? [];
  const said = message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, '');
  const plan = homePlan(said);
  const outputs: string[] = [];
  for (const [i, step] of plan.steps.entries()) {
    const out = yield* useTool(tools, step, i);
    outputs.push(out.isError ? `ERROR ${out.text}` : out.text);
  }
  yield { type: 'text', text: plan.answer(outputs) };
};

let d: TestDaemon | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await d?.close();
  d = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-home-ctx-'));
  dirs.push(dir);
  return dir;
};

const SPEC = {
  version: 1,
  id: 'errors',
  title: 'Errors',
  sources: { recent: { server: 'errors', tool: 'recent', read: { from: 'text-json', path: '$.rows' } } },
  widgets: [
    {
      id: 'list',
      type: 'table',
      x: 0,
      y: 0,
      w: 6,
      h: 3,
      data: { source: 'recent' },
      props: {
        label: 'Recent',
        columns: [
          { field: 'message', label: 'Error' },
          { field: 'count', label: 'Count' },
        ],
      },
    },
  ],
};

async function startHome() {
  const registry = new ProviderRegistry();
  const fake = createFakeProvider({ script });
  registry.register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  const tracker = createFakeTracker({
    id: 'linear',
    displayName: 'Linear',
    items: [
      {
        key: 'ENG-41',
        title: 'Checkout fails for saved cards',
        status: 'st-todo',
        priority: { level: 'urgent', name: 'Urgent' },
      },
      {
        key: 'ENG-44',
        title: 'Tidy the settings copy',
        status: 'st-todo',
        priority: { level: 'low', name: 'Low' },
      },
    ],
  });
  registry.register(
    { kind: 'tracker', id: 'linear', displayName: 'Linear', auth: 'none', tested: true },
    tracker,
  );
  const host = createFakeCodeHost({
    reviewRequests: [
      {
        repo: { host: 'fakehost', owner: 'acme', name: 'web' },
        number: 212,
        url: 'https://fakehost.invalid/acme/web/pull/212',
        title: 'Retry failed webhooks',
        author: 'lena-m',
        draft: false,
        updatedAt: new Date(1_800_000_000_000),
      },
    ],
  });
  registry.register(
    { kind: 'code_host', id: 'fakehost', displayName: 'Fake host', auth: 'none', tested: true },
    host,
  );
  const calls: string[] = [];
  const mcp: McpCaller = {
    server: (_p, id) => (id === 'errors' ? { key: id, displayName: 'Errors', enabled: true } : null),
    listTools: async () => [{ name: 'recent', annotations: { readOnlyHint: true } }],
    callTool: async (_p, _s, tool) => {
      calls.push(tool);
      return { text: JSON.stringify({ rows: [{ message: 'TypeError in checkout.ts', count: 14 }] }) };
    },
  };
  const folder = temp();
  d = await startTestDaemon(
    { providers: registry, ai: { registry, runtime: { idleCloseMs: 0 } } },
    (core, call) => ({
      home: createHome({
        database: core.database,
        core,
        procedures: () => listProcedures(),
        call,
        cwd: folder,
      }),
      dashboards: createDashboards({
        database: core.database,
        specs: memorySpecSource([{ projectId: null, spec: SPEC }]),
        mcp,
      }),
    }),
  );
  d.core.settings.set({ key: 'ai.provider', value: 'fake' });
  await d.core.integrations.connect({ providerId: 'linear', method: 'none' });
  await d.core.integrations.connect({ providerId: 'fakehost', method: 'none' });
  return { fake, tracker, host, calls, folder };
}

/** Sends Home a message and waits for its answer. */
async function ask(text: string) {
  const { api } = d!.client();
  await api.home.send.mutate({ text });
  let t = await api.home.timeline.query({});
  for (let i = 0; i < 400 && (t.running || !t.messages.some((m) => m.kind === 'assistant')); i++) {
    await new Promise((r) => setTimeout(r, 10));
    t = await api.home.timeline.query({});
  }
  return t;
}

describe('Home reads across the product', () => {
  it("reads a space's chat with ai_timeline, without touching the space's session", async () => {
    const { fake, folder } = await startHome();
    const { api } = d!.client();
    const project = d!.core.projects.create({ repoPath: folder, name: 'web' });
    const space = d!.core.spaces.create({
      projectId: project.id,
      title: 'Webhook retries',
      branch: 'webhooks',
      base: 'main',
      worktreePath: folder,
    });
    await api.ai.send.mutate({ spaceId: space.id, text: 'Use exponential backoff, max 5 tries.' });
    for (let i = 0; i < 200; i++) {
      const t = await api.ai.timeline.query({ spaceId: space.id });
      if (t.live.status === 'idle' && t.entries.some((e) => e.kind === 'assistant')) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const spaceSessions = fake.started.length;
    homePlan = () => ({
      steps: [{ tool: 'ai_timeline', args: { spaceId: space.id } }],
      answer: ([out]) =>
        out!.includes('exponential backoff') ? 'They chose exponential backoff.' : `missed: ${out}`,
    });
    const t = await ask('What did the webhook space decide?');
    expect(t.messages.at(-1)).toMatchObject({ kind: 'assistant', text: 'They chose exponential backoff.' });
    // A read tool: no card, and the space's own session was not used or restarted.
    expect(t.actions).toEqual([]);
    expect(fake.started.slice(spaceSessions).map((s) => s.env?.STRUKT_PROCESS)).toEqual(['home']);
  });

  it("reads a dashboard's latest rows with dashboards_get, calling nothing itself", async () => {
    const { calls } = await startHome();
    const { api } = d!.client();
    await api.dashboards.approve.mutate({ dashboardId: 'errors' });
    await api.dashboards.refresh.mutate({ dashboardId: 'errors' });
    expect(calls).toEqual(['recent']);
    homePlan = () => ({
      steps: [{ tool: 'dashboards_get', args: { dashboardId: 'errors' } }],
      answer: ([out]) =>
        out!.includes('TypeError in checkout.ts') ? 'Top error: TypeError in checkout.ts (14).' : out!,
    });
    const t = await ask('What does the errors dashboard show?');
    expect(t.messages.at(-1)?.text).toBe('Top error: TypeError in checkout.ts (14).');
    // Home read the cache: the server was not called again.
    expect(calls).toEqual(['recent']);
  });

  it('answers "What do I need to work on today?" from Work, the tracker and PRs, changing nothing', async () => {
    const { tracker, host } = await startHome();
    await d!.core.work.sync();
    await d!.core.codeReview.sync({ provider: 'fakehost' });
    homePlan = (said) =>
      /work on today/i.test(said)
        ? {
            steps: [
              { tool: 'home_needsYou', args: {} },
              { tool: 'work_board', args: {} },
            ],
            answer: ([needs, board]) => {
              const n = JSON.parse(needs!) as {
                work: { key: string; title: string; priority: string | null }[];
                reviews: { repo: string; number: number; title: string }[];
              };
              const cards = (JSON.parse(board!) as { cards: { key: string | null }[] }).cards;
              const urgent = n.work.filter((w) => w.priority === 'Urgent');
              return [
                `${cards.length} items in Work.`,
                ...urgent.map((w) => `First: ${w.key} ${w.title} (Urgent).`),
                ...n.reviews.map((r) => `Review ${r.repo}#${r.number} ${r.title}.`),
              ].join('\n');
            },
          }
        : { steps: [], answer: () => 'ok' };
    const t = await ask('What do I need to work on today?');
    const answer = t.messages.at(-1)!.text;
    expect(answer).toContain('First: ENG-41 Checkout fails for saved cards (Urgent).');
    expect(answer).toContain('Review acme/web#212 Retry failed webhooks.');
    expect(answer).toMatch(/^2 items in Work\./);
    expect(t.messages.filter((m) => m.kind === 'tool')).toHaveLength(2);
    // Reads only: no cards, no tracker writes, nothing posted to the code host.
    expect(t.actions).toEqual([]);
    expect(tracker.calls.filter((c) => !/^(listAssigned|statuses|whoami|getItem)/.test(c))).toEqual([]);
    expect(host.reviews).toEqual([]);
  });
});
