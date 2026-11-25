/**
 * The AI's six steps of building a dashboard, on a scripted fake agent: no tokens.
 * A Resend-shaped fake server gives daily email counts and the latest emails. The agent
 * inspects (fields with path and type), finds metrics in the sampled fields, offers cards with
 * what each shows and why, proposes a plan, and the user changes, drops or rejects it. Nothing
 * lands in `.strukt/dashboards/` before Build it, and a proposal on a field the data doesn't have
 * is refused before any card shows, with the reason sent back.
 */
import { createDashboards, projectSpecSource, type McpCaller } from '@strukt/core';
import { dashboardApprovals } from '@strukt/db';
import { createHome } from '@strukt/home';
import { ProviderRegistry, type AgentEvent, type HostTool } from '@strukt/providers';
import { createFakeProvider, type FakeScript } from '@strukt/providers/testing';
import type { DashboardPlanPreview, SampledField } from '@strukt/shared';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

const DAYS = Array.from({ length: 14 }, (_, i) => {
  const date = new Date(Date.UTC(2026, 9, 25 + i)).toISOString().slice(0, 10);
  return { date, sent: 1000 + i * 10, delivered: 990 + i * 10, failed: 10 };
});
const EMAILS = [
  {
    id: 'e1',
    to: 'a@example.com',
    subject: 'Welcome',
    last_event: 'delivered',
    created_at: '2026-11-07T10:00:00Z',
  },
  {
    id: 'e2',
    to: 'b@example.com',
    subject: 'Receipt',
    last_event: 'bounced',
    created_at: '2026-11-07T11:00:00Z',
  },
  { id: 'e3', to: 'c@example.com', subject: 'Reset', last_event: 'sent', created_at: '2026-11-07T12:00:00Z' },
];

const METRICS = {
  server: 'resend',
  tool: 'get-email-metrics',
  args: { days: 14 },
  read: { from: 'structured', path: '$.data' },
};
const stat = (id: string, x: number, label: string, field: string) => ({
  id,
  type: 'stat',
  x,
  y: 0,
  w: 3,
  h: 1,
  data: { source: 'metrics', reduce: { op: 'sum', field } },
  props: { label },
});
const SENT = stat('sent', 0, 'Sent, 14 days', 'sent');
const DELIVERED = stat('delivered', 3, 'Delivered, 14 days', 'delivered');
const FAILED = stat('failed', 6, 'Failed, 14 days', 'failed');
const OVER_TIME = {
  id: 'per-day',
  type: 'line',
  x: 0,
  y: 1,
  w: 12,
  h: 2,
  data: { source: 'metrics', sort: { field: 'date', dir: 'asc' } },
  props: { label: 'Sent per day', x: 'date', series: [{ field: 'sent', label: 'Sent' }] },
};
const EMAIL_SPEC = {
  version: 1,
  id: 'email-health',
  title: 'Email health',
  sources: { metrics: METRICS },
  widgets: [SENT, DELIVERED, FAILED, OVER_TIME],
};

/** What the scripted agent heard back from its tools, in order. */
let heard: { tool: string; ok: boolean; text: string }[] = [];

async function* callTool(tools: readonly HostTool[], name: string, args: Record<string, unknown>) {
  const id = `tu-${heard.length}`;
  yield { type: 'tool_use', id, name: `mcp__strukt__${name}`, input: args } as AgentEvent;
  const t = tools.find((x) => x.name === name);
  const out = t ? await t.run(args) : { text: `no tool ${name}`, isError: true };
  heard.push({ tool: name, ok: !out.isError, text: out.text });
  yield { type: 'tool_result', toolUseId: id, ok: !out.isError, output: out.text } as AgentEvent;
  return out;
}

/**
 * The builder on the fake agent. It always proposes the same four widgets first; when the
 * builder sends some back as charting fields the data doesn't have, it drops exactly those and
 * proposes again, as the instructions ask.
 */
const script: FakeScript = async function* ({ message, session }) {
  const tools = session.options.hostTools!.tools;
  const projectId = /\[([^\]]+)\], built from Home/.exec(session.options.instructions ?? '')![1]!;
  const said = message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, '');
  if (/email dashboard/.test(said)) {
    // Step 1: inspect the data, read-only, through Strukt.
    const sample = yield* callTool(tools, 'dashboardBuilder_sample', { projectId, source: METRICS });
    const fields = (JSON.parse(sample.text) as { fields: SampledField[] }).fields.map((f) => f.path);
    // Steps 2 to 4: metrics from the sampled fields, offered as cards with what and why.
    const can = (f: string) => fields.includes(f);
    yield* callTool(tools, 'offer_choices', {
      question: 'Which dashboards?',
      style: 'cards',
      multiple: true,
      options: [
        {
          id: 'email',
          title: 'Email health',
          detail: can('failed')
            ? 'Sent, delivered and failed, with sent per day.'
            : 'Sent and delivered per day.',
          why: 'The sample has daily counts for 14 days.',
          widgets: ['stat', 'line'],
          fields: fields.filter((f) => ['date', 'sent', 'delivered', 'failed'].includes(f)),
          tools: ['resend/get-email-metrics'],
        },
        {
          id: 'latest',
          title: 'Latest emails',
          detail: 'The last emails with their status.',
          why: 'Shows which emails bounce as they happen.',
          widgets: ['list'],
          fields: ['subject', 'last_event', 'created_at'],
          tools: ['resend/list-emails'],
        },
      ],
    });
    return;
  }
  if (/cards without why/.test(said)) {
    yield* callTool(tools, 'offer_choices', {
      question: 'Which?',
      style: 'cards',
      options: [
        { id: 'a', title: 'A', detail: 'Shows A', tools: ['resend/get-email-metrics'] },
        { id: 'b', title: 'B', detail: 'Shows B', tools: ['resend/get-email-metrics'] },
      ],
    });
    return;
  }
  if (/plan it/.test(said)) {
    // Step 5: the plan. A first try may chart fields the data lacks; fix exactly those.
    let spec: Record<string, unknown> = { ...EMAIL_SPEC };
    const first = yield* callTool(tools, 'dashboardBuilder_build', { projectId, spec });
    if (first.isError) {
      const refused = [...first.text.matchAll(/widgets\.\d+ \(([\w-]+)\)/g)].map((m) => m[1]);
      spec = { ...spec, widgets: EMAIL_SPEC.widgets.filter((w) => !refused.includes(w.id)) };
      yield* callTool(tools, 'dashboardBuilder_build', { projectId, spec });
    }
    yield { type: 'text', text: 'The card shows the plan.' };
    return;
  }
  if (/as a bar, without delivered/.test(said)) {
    // Step 6: change one card's widget, drop another.
    const widgets = [
      SENT,
      FAILED,
      { ...OVER_TIME, type: 'bar', props: { ...OVER_TIME.props, label: 'Sent per day' } },
    ];
    yield* callTool(tools, 'dashboardBuilder_build', { projectId, spec: { ...EMAIL_SPEC, widgets } });
    yield { type: 'text', text: 'Here is the changed plan.' };
    return;
  }
  yield { type: 'text', text: 'What would you like to see?' };
};

let d: TestDaemon;
let folder: string;
let projectId: string;
let called: string[];
let withFailed: boolean;

beforeEach(async () => {
  heard = [];
  called = [];
  withFailed = true;
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-api-steps-')));
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    createFakeProvider({ script }),
  );
  const mcp: McpCaller = {
    server: (_p, id) => (id === 'resend' ? { key: id, displayName: 'Resend', enabled: true } : null),
    listTools: async () => [
      { name: 'get-email-metrics', annotations: { readOnlyHint: true } },
      { name: 'list-emails', annotations: { readOnlyHint: true } },
      { name: 'send-email', annotations: { readOnlyHint: false } },
    ],
    callTool: async (_p, _s, tool) => {
      called.push(tool);
      if (tool === 'list-emails') return { text: '', structured: { object: 'list', data: EMAILS } };
      const data = withFailed ? DAYS : DAYS.map(({ failed: _f, ...day }) => day);
      return { text: '', structured: { object: 'list', data } };
    },
  };
  d = await startTestDaemon({ ai: { registry, runtime: { idleCloseMs: 0 } } }, (core, call) => ({
    home: createHome({
      database: core.database,
      core,
      procedures: () => listProcedures(),
      call,
      cwd: folder,
    }),
    dashboards: createDashboards({
      database: core.database,
      specs: projectSpecSource({ files: core.dashboardFiles, projectIds: () => [projectId] }),
      mcp,
    }),
  }));
  d.core.settings.set({ key: 'ai.provider', value: 'fake' });
  projectId = d.core.projects.create({ repoPath: folder, name: 'web' }).id;
});
afterEach(async () => {
  await d.close();
  rmSync(folder, { recursive: true, force: true });
});

async function say(text: string) {
  const { api } = d.client();
  const before = (await api.projectChat.timeline.query({ projectId })).messages.length;
  await api.projectChat.send.mutate({ projectId, text });
  let t = await api.projectChat.timeline.query({ projectId });
  for (let i = 0; i < 400 && (t.running || t.messages.length <= before + 1); i++) {
    await new Promise((r) => setTimeout(r, 10));
    t = await api.projectChat.timeline.query({ projectId });
  }
  for (let i = 0; i < 300 && t.running; i++) {
    await new Promise((r) => setTimeout(r, 10));
    t = await api.projectChat.timeline.query({ projectId });
  }
  return t;
}

const dashboardsFolder = () => join(folder, '.strukt', 'dashboards');
const savedFiles = () => (existsSync(dashboardsFolder()) ? readdirSync(dashboardsFolder()) : []);
const approvals = () => d.core.database.db.select().from(dashboardApprovals).all();
const planOf = (t: Awaited<ReturnType<typeof say>>) => {
  const card = t.actions.filter((a) => a.path === 'dashboardBuilder.build').at(-1)!;
  return { card, p: (card.found as unknown as { preview: DashboardPlanPreview }).preview };
};

describe('the AI’s six steps on a Resend-shaped server', () => {
  it('step 1: the sample shows each field with its path and type, read-only, saving nothing', async () => {
    await say('an email dashboard');
    expect(heard[0]).toMatchObject({ tool: 'dashboardBuilder_sample', ok: true });
    const sample = JSON.parse(heard[0]!.text) as { fields: SampledField[]; total: number };
    expect(sample.total).toBe(14);
    expect(sample.fields.map((f) => [f.path, f.type])).toEqual([
      ['date', 'time'],
      ['sent', 'number'],
      ['delivered', 'number'],
      ['failed', 'number'],
    ]);
    expect(called).toEqual(['get-email-metrics']);
    expect(savedFiles()).toEqual([]);
  });

  it('steps 3 and 4: each option card names its widgets, fields and call, with what it shows and why', async () => {
    const t = await say('an email dashboard');
    const choose = t.actions.find((a) => a.kind === 'choose')!;
    const options = (choose.found as { options: Record<string, unknown>[] }).options;
    expect(options).toHaveLength(2);
    for (const o of options) {
      expect(o.detail).toEqual(expect.any(String));
      expect(o.why).toEqual(expect.any(String));
      expect((o.widgets as string[]).length).toBeGreaterThan(0);
      expect((o.fields as string[]).length).toBeGreaterThan(0);
      expect((o.tools as string[]).length).toBeGreaterThan(0);
    }
    expect(options[0]!.fields).toEqual(['date', 'sent', 'delivered', 'failed']);
  });

  it('cards that leave out why, widgets or fields go back to the agent, and none show', async () => {
    const t = await say('cards without why');
    expect(heard[0]).toMatchObject({ tool: 'offer_choices', ok: false });
    expect(heard[0]!.text).toMatch(/options\.a: add why/);
    expect(heard[0]!.text).toMatch(/options\.b: add fields/);
    expect(heard[0]!.text).toMatch(/Nothing was shown to the user/);
    expect(t.actions.filter((a) => a.kind === 'choose')).toEqual([]);
  });

  it('step 5: the plan has sent, delivered, failed and over time, and nothing is saved before Build it', async () => {
    const t = await say('plan it');
    expect(heard.map((h) => [h.tool, h.ok])).toEqual([['dashboardBuilder_build', true]]);
    const { card, p } = planOf(t);
    expect(p.spec.widgets.map((w) => w.id)).toEqual(['sent', 'delivered', 'failed', 'per-day']);
    expect(p.results.sent!.rows[0]).toMatchObject({ value: DAYS.reduce((n, x) => n + x.sent, 0) });
    expect(p.results.failed!.rows[0]).toMatchObject({ value: 140 });
    expect(p.results['per-day']!.rows).toHaveLength(14);
    expect(p.calls[0]!.fields!.map((f) => f.path)).toEqual(['date', 'sent', 'delivered', 'failed']);
    // Only read-only sampling ran; the repo's folder and the approvals are untouched.
    expect(called.every((c) => c === 'get-email-metrics')).toBe(true);
    expect(savedFiles()).toEqual([]);
    expect(approvals()).toEqual([]);
    const { api } = d.client();
    const done = await api.projectChat.confirm.mutate({ projectId, actionId: card.id });
    expect(done.status).toBe('done');
    expect(savedFiles()).toEqual(['email-health.json']);
    expect(approvals().map((a) => a.sourceId)).toEqual(['metrics']);
  });

  it('a server without a failed field: the failed chart is refused before it shows, with the reason sent back', async () => {
    withFailed = false;
    const t = await say('plan it');
    expect(heard.map((h) => [h.tool, h.ok])).toEqual([
      ['dashboardBuilder_build', false],
      ['dashboardBuilder_build', true],
    ]);
    expect(heard[0]!.text).toMatch(/widgets\.2 \(failed\): reduce names failed, which no sampled row has/);
    expect(heard[0]!.text).toMatch(/The rows have date, sent, delivered/);
    expect(heard[0]!.text).toMatch(/nothing was shown to the user/);
    // One card only, the fixed plan, with no failed chart.
    const cards = t.actions.filter((a) => a.path === 'dashboardBuilder.build');
    expect(cards).toHaveLength(1);
    const { p } = planOf(t);
    expect(p.spec.widgets.map((w) => w.id)).toEqual(['sent', 'delivered', 'per-day']);
    expect(savedFiles()).toEqual([]);
  });

  it('step 6: change one card’s widget and drop one, then reject: nothing is saved', async () => {
    let t = await say('plan it');
    const { api } = d.client();
    // Change the plan: decline, then say what to change.
    await api.projectChat.decline.mutate({ projectId, actionId: planOf(t).card.id });
    expect(savedFiles()).toEqual([]);
    t = await say('as a bar, without delivered');
    const { card, p } = planOf(t);
    expect(p.spec.widgets.map((w) => [w.id, w.type])).toEqual([
      ['sent', 'stat'],
      ['failed', 'stat'],
      ['per-day', 'bar'],
    ]);
    // Reject all: Not now saves nothing.
    await api.projectChat.decline.mutate({ projectId, actionId: card.id });
    expect(savedFiles()).toEqual([]);
    expect(approvals()).toEqual([]);
  });
});
