/* eslint-disable @typescript-eslint/no-explicit-any -- samples are read back as loose JSON */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GovernorStatus, Level, UsageSample } from '@strukt/governor';
import { createLogger, setLogTap, type WindowReport } from '@strukt/shared';
import { Writable } from 'node:stream';
import { createRecorder, type CallSlice, type RecorderDeps, type RecorderSettings } from './recorder';
import { createDiagnosticsStore, hourFile } from './store';
import { LogDedup, normalizeMessage } from './logs';
import { summarize, summaryMarkdown } from './summary';
import { prepareSessionFolder } from './session';

const SECRET = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'; // strukt:allow-secret
const GH = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'; // strukt:allow-secret
const PROMPT = 'Please refactor the billing module and keep the secret plan quiet';
const CONTENT = 'export const hidden = "file contents never stored";';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'strukt-diag-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function status(level: Level = 'ok', free = 0.5): GovernorStatus {
  return {
    at: 0,
    memory: {
      total: 16 * 1024 ** 3,
      free,
      swap: 0.1,
      pressure: 1,
      level,
      thresholds: {
        startAt: 0.45,
        tightBelow: 0.3,
        criticalBelow: 0.15,
        emergencyBelow: 0.08,
        emergencySwap: 0.85,
      },
    },
    slots: {
      mode: 'auto',
      capacity: 4,
      ceiling: 4,
      fixed: 2,
      used: 1,
      running: [],
      waiting: [],
      waitingOnYou: 0,
      memoryAllows: 2,
      queuePaused: false,
      perProject: {},
    },
    heldBy: `waiting, token=${SECRET}`,
    lastStartAt: null,
    frozen: [],
    pacing: true,
    editorsAsleep: false,
    editorsKeptWarm: 2,
    warmEditors: 2,
    keepingAwake: false,
    spaceBytes: 500 * 1024 ** 2,
    struktBytes: 300 * 1024 ** 2,
    sampledAt: 0,
    terminals: [],
  };
}

function usage(): UsageSample {
  return {
    at: 0,
    spaces: [],
    spaceBytes: 0,
    struktBytes: 0,
    groups: [
      {
        id: 'spc_1:10:1',
        spaceId: 'spc_1',
        kind: 'tool',
        label: `curl -H "Authorization: Bearer ${GH}" https://api.example.com`,
        protected: false,
        rootPid: 10,
        processes: [],
        bytes: 200 * 1024 ** 2,
        cpuNs: 0,
        stopped: false,
        cpu: 12,
      },
      {
        id: 'editor:20:1',
        spaceId: null,
        kind: 'editor',
        label: 'editor server',
        protected: true,
        rootPid: 20,
        processes: [],
        bytes: 900 * 1024 ** 2,
        cpuNs: 0,
        stopped: false,
        cpu: 3,
      },
    ],
  };
}

const report = (): WindowReport => ({
  longTasks: { count: 2, totalMs: 180, maxMs: 120 },
  frames: { stalls: 1, maxMs: 90 },
  dom: { nodes: 4200 },
  heap: { usedBytes: 40 * 1024 ** 2, totalBytes: 60 * 1024 ** 2 },
  listeners: 310,
  switches: [{ kind: 'switch', count: 3, p50: 25, p95: 40, max: 44 }],
  ipc: [{ path: 'spaces.list', count: 10, errors: 0, p50: 4, p95: 9, max: 12 }],
});

interface Harness {
  deps: RecorderDeps;
  settings: RecorderSettings;
  clock: { now: number };
  level: { value: Level };
  tap: { fn: ((line: string) => void) | undefined };
  changes: [boolean, string][];
}

function harness(extra: Partial<RecorderDeps> = {}): Harness {
  const clock = { now: Date.UTC(2026, 10, 9, 10, 0, 0) };
  const settings: RecorderSettings = {
    on: false,
    intervalMs: 60_000,
    maxBytes: 64 * 1024 ** 2,
    keepMs: 7 * 86_400_000,
  };
  const level = { value: 'ok' as Level };
  const tap = { fn: undefined as ((line: string) => void) | undefined };
  const changes: [boolean, string][] = [];
  let seq = 0;
  const calls: CallSlice[] = [
    {
      kind: 'mcp',
      service: 'mcp:tracker',
      name: 'list_issues',
      spaceId: null,
      purpose: 'strukt',
      outcome: 'ok',
      startedAt: 0,
      endedAt: 420,
      firstByteMs: 100,
      usage: {},
    },
    {
      kind: 'turn',
      service: 'claude',
      name: PROMPT,
      spaceId: 'spc_1',
      purpose: 'space',
      outcome: 'ok',
      startedAt: 0,
      endedAt: 30_000,
      firstByteMs: null,
      usage: { 'claude-opus-5-5': { input: 1000, output: 200 } },
    },
  ];
  const deps: RecorderDeps = {
    dir,
    settings: () => settings,
    now: () => clock.now,
    level: () => level.value,
    tapLogs: (fn) => (tap.fn = fn),
    onChange: (on, reason) => changes.push([on, reason]),
    loopDelay: () => ({
      enable: () => true,
      disable: () => true,
      reset: () => {},
      percentile: (p: number) => p * 1e5,
      max: 4e7,
      count: 10,
    }),
    sources: {
      engine: () => ({
        rss: 200 * 1024 ** 2,
        heapUsed: 50 * 1024 ** 2,
        heapTotal: 80 * 1024 ** 2,
        external: 1,
        arrayBuffers: 1,
        resources: { Timeout: 5, PipeWrap: 2 },
      }),
      governor: () => ({ status: status(level.value), usage: usage() }),
      editor: () => ({ state: 'running', restarts: 0, generation: 1 }),
      calls: () => calls,
      events: (after) =>
        after >= seq
          ? [
              {
                seq: ++seq,
                at: clock.now,
                type: 'governor.froze',
                subjectId: 'spc_1',
                data: { level: 'ok', free: 50, label: `npm test --token ${SECRET}`, title: PROMPT, bytes: 1 },
              },
            ]
          : [],
      lastSeq: () => seq,
      steps: () => ({ housekeeping: { failures: 0, timeouts: 0 } }),
      codeRuns: () => ({ runs: 1, outcomes: { ok: 1 } }),
    },
    ...extra,
  };
  return { deps, settings, clock, level, tap, changes };
}

const allText = (d: string) =>
  readdirSync(join(d, 'samples'))
    .map((f) => readFileSync(join(d, 'samples', f), 'utf8'))
    .join('');

describe('the diagnostics recorder', () => {
  it('records nothing and writes nothing while off', () => {
    const h = harness();
    const r = createRecorder(h.deps);
    r.tick();
    r.noteProcedure('spaces.list', 5, true);
    expect(r.report(report())).toEqual({ recording: false });
    expect(r.status().recording).toBe(false);
    expect(() => readdirSync(join(dir, 'samples'))).toThrow();
    expect(h.tap.fn).toBeUndefined();
  });

  it('marks a sleep and leaves timings that span it out of the stats', () => {
    const t0 = Date.UTC(2026, 10, 9, 10, 0, 0);
    const calls: CallSlice[] = [
      // Started before the sleep, failed after it: 240 s of wall clock, mostly asleep.
      {
        kind: 'mcp',
        service: 'mcp:mail',
        name: 'list_emails',
        spaceId: null,
        purpose: 'dashboard',
        outcome: 'error',
        startedAt: t0 + 5_000,
        endedAt: t0 + 245_000,
        firstByteMs: null,
        usage: {},
      },
      {
        kind: 'mcp',
        service: 'mcp:mail',
        name: 'list_domains',
        spaceId: null,
        purpose: 'dashboard',
        outcome: 'ok',
        startedAt: t0 + 250_000,
        endedAt: t0 + 250_300,
        firstByteMs: null,
        usage: {},
      },
    ];
    const h = harness({
      sources: {
        calls: (from, to) => calls.filter((c) => (c.endedAt ?? 0) > from && (c.endedAt ?? 0) <= to),
      },
    });
    const r = createRecorder(h.deps);
    h.settings.on = true;
    r.tick();
    h.clock.now = t0 + 241_000;
    r.noteSleep(t0 + 10_000, t0 + 240_000);
    h.clock.now = t0 + 245_000;
    r.noteProcedure('dashboards.get', 238_000, true);
    r.noteHousekeeping('dashboards', 240_000, false);
    r.noteProcedure('spaces.list', 12, true);
    h.clock.now = t0 + 300_000;
    r.tick();
    const [sample] = r.read(0, h.clock.now).filter((x) => x.kind === 'sample') as Record<string, any>[];
    expect(sample!.sleeps).toEqual([{ from: t0 + 10_000, to: t0 + 240_000, ms: 230_000 }]);
    expect(sample!.spannedSleep).toEqual({ procedures: 1, housekeeping: 1, calls: 1 });
    expect(sample!.procedures).toEqual([expect.objectContaining({ path: 'spaces.list', count: 1 })]);
    expect(sample!.housekeeping).toBeUndefined();
    expect(sample!.calls).toEqual([expect.objectContaining({ tool: 'list_domains', count: 1, max: 300 })]);
    const summary = summarize(r.read(0, h.clock.now), t0, h.clock.now);
    expect(summary.sleeps).toHaveLength(1);
    expect(summary.spannedSleep).toBe(3);
    expect(summaryMarkdown(summary)).toMatch(/The Mac slept 1 time \(3\.8 min in all/);
    r.close();
  });

  it('samples every interval once on, with every source', () => {
    const h = harness();
    const r = createRecorder(h.deps);
    h.settings.on = true;
    r.tick();
    expect(h.changes).toEqual([[true, 'setting']]);
    expect(h.tap.fn).toBeTypeOf('function');
    r.noteProcedure('spaces.list', 12, true);
    r.noteProcedure('spaces.list', 300, false);
    r.noteHousekeeping('dashboards', 1500, true);
    r.report(report());
    h.clock.now += 30_000;
    r.tick();
    expect(r.status().samples).toBe(0);
    h.clock.now += 30_000;
    r.tick();
    const st = r.status();
    expect(st.samples).toBe(1);
    expect(st.size.bytes).toBeGreaterThan(0);
    const [sample] = r.read(0, h.clock.now).filter((x) => x.kind === 'sample') as Record<string, any>[];
    expect(sample!.engine.handles).toBe(7);
    expect(sample!.engine.loopLag.max).toBe(40);
    expect(sample!.memory.level).toBe('ok');
    expect(sample!.procedures[0]).toMatchObject({ path: 'spaces.list', count: 2, errors: 1, max: 300 });
    expect(sample!.housekeeping[0]).toMatchObject({ name: 'dashboards', count: 1 });
    expect(sample!.calls[0]).toMatchObject({
      kind: 'mcp',
      service: 'mcp:tracker',
      tool: 'list_issues',
      firstByteMs: 100,
    });
    expect(sample!.turns[0]).toMatchObject({
      spaceId: 'spc_1',
      count: 1,
      maxMs: 30_000,
      usage: { input: 1000, output: 200 },
    });
    expect(sample!.window).toMatchObject({ dom: { nodes: 4200 }, listeners: 310, reports: 1 });
    expect(sample!.processes.map((p: { kind: string }) => p.kind)).toEqual(['editor', 'tool']);
    expect(sample!.decisions[0]).toMatchObject({ type: 'governor.froze', data: { level: 'ok', free: 50 } });
    expect(sample!.codeRuns).toEqual({ runs: 1, outcomes: { ok: 1 } });
    expect(sample!.self.sampleMs).toBeGreaterThanOrEqual(0);
    // The next sample starts over.
    h.clock.now += 60_000;
    r.tick();
    const second = r
      .read(0, h.clock.now)
      .filter((x) => x.kind === 'sample')
      .at(-1) as Record<string, any>;
    expect(second.procedures).toBeUndefined();
    expect(second.window).toBeUndefined();
  });

  it('keeps warnings and errors deduplicated with counts, and drops the rest', () => {
    const h = harness();
    const r = createRecorder(h.deps);
    h.settings.on = true;
    r.tick();
    const line = (level: number, msg: string, extra: object = {}) =>
      JSON.stringify({ level, time: new Date(h.clock.now).toISOString(), msg, part: 'mcp', ...extra });
    for (let i = 0; i < 5; i++)
      h.tap.fn!(
        line(50, `server 7${i} did not answer`, {
          err: { type: 'Error', message: `timeout after ${i}00 ms` },
        }),
      );
    h.tap.fn!(line(40, 'slow refresh'));
    h.tap.fn!(line(30, 'just info'));
    h.clock.now += 60_000;
    r.tick();
    const logs = r.read(0, h.clock.now).filter((x) => x.kind === 'log') as Record<string, any>[];
    expect(logs).toHaveLength(2);
    expect(logs.find((l) => l.level === 'error')).toMatchObject({
      count: 5,
      example: { part: 'mcp', err: { type: 'Error' } },
    });
    const sample = r.read(0, h.clock.now).find((x) => x.kind === 'sample') as Record<string, any>;
    expect(sample.logs).toEqual({ warn: 1, error: 5 });
  });

  it('stores no secret, prompt, file content or chat text, whatever the sources hand it', () => {
    const h = harness();
    const r = createRecorder(h.deps);
    h.settings.on = true;
    r.tick();
    h.tap.fn!(
      JSON.stringify({
        level: 50,
        msg: `call failed with Bearer ${GH}`,
        part: 'ai',
        prompt: PROMPT,
        text: PROMPT,
        content: CONTENT,
        apiKey: SECRET,
        err: { type: 'Error', message: `401 for key ${SECRET}` },
      }),
    );
    h.tap.fn!(JSON.stringify({ level: 40, msg: `token=${SECRET}&x=1`, input: { message: PROMPT } }));
    r.noteProcedure('ai.send', 40, true);
    r.report(report());
    h.clock.now += 60_000;
    r.tick();
    h.settings.on = false;
    r.tick();
    const text = allText(dir);
    for (const bad of [SECRET, GH, PROMPT, CONTENT, 'billing module', 'file contents'])
      expect(text, `${bad} reached the samples`).not.toContain(bad);
    expect(text).toContain('[redacted]');
  });

  it('pauses while memory is critical and says so once', () => {
    const h = harness();
    const r = createRecorder(h.deps);
    h.settings.on = true;
    r.tick();
    h.level.value = 'critical';
    for (let i = 0; i < 3; i++) {
      h.clock.now += 60_000;
      r.tick();
    }
    expect(r.status().paused).toBe('memory critical');
    expect(r.status().samples).toBe(0);
    expect(r.read(0, h.clock.now).filter((x) => x.kind === 'paused')).toHaveLength(1);
    h.level.value = 'tight';
    h.clock.now += 60_000;
    r.tick();
    expect(r.status().paused).toBeNull();
    expect(r.status().samples).toBe(1);
  });

  it('stops when the setting goes off, and on close', () => {
    const h = harness();
    const r = createRecorder(h.deps);
    h.settings.on = true;
    r.tick();
    h.settings.on = false;
    h.clock.now += 1000;
    r.tick();
    expect(h.changes).toEqual([
      [true, 'setting'],
      [false, 'setting'],
    ]);
    expect(h.tap.fn).toBeUndefined();
    expect(r.read(0, h.clock.now).map((x) => x.kind)).toEqual(['started', 'sample', 'stopped']);
    h.settings.on = true;
    r.tick();
    r.close();
    expect(h.changes.at(-1)).toEqual([false, 'engine stopped']);
  });

  it('writes the Claude session folder when it starts', () => {
    const h = harness({ prepare: prepareSessionFolder });
    const r = createRecorder(h.deps);
    h.settings.on = true;
    r.tick();
    const skill = readFileSync(join(dir, '.claude', 'skills', 'strukt-diagnostics', 'SKILL.md'), 'utf8');
    expect(skill).toMatch(/^---\nname: strukt-diagnostics\n/);
    const settings = JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'));
    expect(settings.permissions.deny).toContain('Read(./samples/**)');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(r.status().run.loop).toContain('claude --model claude-haiku-5-5 "/loop 20m /strukt-diagnostics"');
    // Write(...) rules are ignored by Claude Code: the findings file is edited.
    expect(settings.permissions.allow).toEqual([
      'Bash(strukt diagnostics status:*)',
      'Bash(strukt diagnostics summary:*)',
      'Bash(strukt diagnostics export:*)',
      'Read(./findings.md)',
      'Edit(./findings.md)',
    ]);
    expect(skill).toContain('one per Bash call');
    expect(skill).toContain('Write it with the Edit tool');
    expect(skill).toContain('Settings › Advanced › strukt command');
  });

  it('prints a one-run command that works headless: allowed tools passed, stdin closed', () => {
    const h = harness({ prepare: prepareSessionFolder });
    const r = createRecorder(h.deps);
    const once = r.status().run.once;
    // claude -p ignores an untrusted folder's settings, so the tools come on the command line,
    // after the prompt (--allowedTools takes every argument after it).
    expect(once).toMatch(
      /claude -p "Use the strukt-diagnostics skill once\." --model claude-haiku-5-5 --allowedTools /,
    );
    for (const tool of [
      '"Bash(strukt diagnostics status:*)"',
      '"Bash(strukt diagnostics summary:*)"',
      '"Bash(strukt diagnostics export:*)"',
      '"Read(./findings.md)"',
      '"Edit(./findings.md)"',
    ])
      expect(once).toContain(tool);
    expect(once).not.toContain('Write(');
    expect(once.endsWith(' < /dev/null')).toBe(true);
  });

  it('costs little per sample', () => {
    const h = harness();
    const r = createRecorder(h.deps);
    h.settings.on = true;
    r.tick();
    for (let i = 0; i < 50; i++) {
      for (let j = 0; j < 200; j++) r.noteProcedure(`p${j % 40}.list`, j, true);
      h.clock.now += 60_000;
      r.tick();
    }
    const st = r.status();
    expect(st.samples).toBe(50);
    // Generous for a loaded CI machine; the real figure is in docs/testing/performance.md.
    expect(st.overhead.sampleMs).toBeLessThan(25);
  });
});

describe('the samples store', () => {
  it('keeps one file per hour and prunes by age, then by size, never the newest', () => {
    const store = createDiagnosticsStore(join(dir, 'samples'));
    const t0 = Date.UTC(2026, 10, 1, 0, 0, 0);
    for (let h = 0; h < 10; h++)
      store.append([{ kind: 'sample', at: t0 + h * 3_600_000, pad: 'x'.repeat(1000) }], t0 + h * 3_600_000);
    expect(store.usage().files).toBe(10);
    expect(readdirSync(join(dir, 'samples'))[0]).toBe(hourFile(t0));
    const now = t0 + 10 * 3_600_000;
    // Hours that ended more than 5 hours ago go.
    expect(store.prune(now, 1e9, 5 * 3_600_000)).toBe(4);
    expect(store.usage().files).toBe(6);
    store.prune(now, 1, 1e12);
    expect(store.usage().files).toBe(1);
    expect(store.read(0, now).map((r) => r.at)).toEqual([t0 + 9 * 3_600_000]);
  });

  it('skips a line cut short by a crash', () => {
    const store = createDiagnosticsStore(join(dir, 'samples'));
    const at = Date.UTC(2026, 10, 1, 3, 0, 0);
    store.append([{ kind: 'sample', at }], at);
    writeFileSync(join(dir, 'samples', hourFile(at)), '{"kind":"sample","at":', { flag: 'a' });
    expect(store.read(0, at + 1)).toHaveLength(1);
  });

  it('only lets you read and write it', () => {
    const store = createDiagnosticsStore(join(dir, 'samples'));
    store.append([{ kind: 'sample', at: 1 }], 1);
    expect(statSync(join(dir, 'samples')).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, 'samples', hourFile(1))).mode & 0o777).toBe(0o600);
  });
});

describe('log lines', () => {
  it('fold ids, numbers, paths and quoted values together', () => {
    expect(normalizeMessage('space spc_ab12cd34 at /Users/me/code/x failed after 300 ms "why"')).toBe(
      'space <id> at <path> failed after <n> ms <text>',
    );
  });

  it('reach the tap through a real logger, redacted', () => {
    const log = createLogger({ stream: new Writable({ write: (_c, _e, cb) => cb() }) });
    const dedup = new LogDedup();
    setLogTap((line) => dedup.feed(line));
    try {
      log.error({ part: 'mcp', apiKey: SECRET }, `failed with ${GH}`);
      log.info('ignored');
    } finally {
      setLogTap(undefined);
    }
    log.error('after the tap is gone');
    const { rows } = dedup.drain(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.example.part).toBe('mcp');
    expect(JSON.stringify(rows)).not.toContain(GH);
    expect(JSON.stringify(rows)).not.toContain(SECRET);
  });
});

describe('the summary', () => {
  const base = Date.UTC(2026, 10, 9, 0, 0, 0);
  const sample = (i: number, extra: Record<string, unknown> = {}) => ({
    kind: 'sample' as const,
    at: base + i * 60_000,
    ms: 60_000,
    engine: {
      rss: (200 + i) * 1024 ** 2,
      heapUsed: 50 * 1024 ** 2,
      handles: 10,
      cpu: i === 30 ? 95 : 3,
      loopLag: { p50: 1, p99: 5, max: 9 },
    },
    memory: { free: 50, level: 'ok' },
    governor: {
      level: 'ok',
      thresholds: { startAt: 45, tightBelow: 30, criticalBelow: 15 },
      slotsUsed: 1,
      capacity: 4,
      heldBy: null,
      struktBytes: 300 * 1024 ** 2,
    },
    procedures: [{ path: 'spaces.list', count: 10, errors: 0, p50: 5, p95: i === 30 ? 900 : 9, max: 12 }],
    self: { sampleMs: 2, cpuMs: 1, lastWriteBytes: 2000 },
    ...(i === 30 ? { activity: { 'space.created': 2 } } : {}),
    ...extra,
  });

  it('flags growth, finds spikes with what was happening, and questions governor decisions', () => {
    const records = Array.from({ length: 61 }, (_, i) =>
      sample(
        i,
        i === 40
          ? {
              decisions: [
                {
                  at: base + 40 * 60_000,
                  type: 'governor.froze',
                  subjectId: 'spc_1',
                  data: { level: 'ok', free: 52 },
                },
              ],
            }
          : {},
      ),
    );
    records.push({
      kind: 'log',
      at: base,
      fingerprint: 'abc',
      level: 'error',
      count: 7,
      firstAt: base,
      lastAt: base + 1,
      example: { msg: 'mcp failed', part: 'mcp' },
    } as never);
    const s = summarize(records, base, base + 3_600_000);
    expect(s.samples).toBe(61);
    const rss = s.trends.find((t) => t.series === 'engine.rss')!;
    expect(rss.flagged).toBe(true);
    expect(rss.perHour).toBeGreaterThan(50);
    expect(s.trends.find((t) => t.series === 'engine.heapUsed')!.flagged).toBe(false);
    const cpu = s.spikes.find((x) => x.series === 'engine.cpu')!;
    expect(cpu.activity.events).toEqual({ 'space.created': 2 });
    expect(cpu.activity.procedures[0]!.path).toBe('spaces.list');
    expect(s.errors[0]).toMatchObject({ count: 7, level: 'error' });
    expect(s.procedures[0]).toMatchObject({
      name: 'spaces.list',
      count: 610,
      p95: 9,
      worstP95: 900,
      slow: false,
    });
    expect(s.governor.questionable[0]!.note).toContain('froze while memory was ok (52% free)');
    expect(s.overhead.cpuShare).toBeGreaterThan(0);
    const md = summaryMarkdown(s);
    expect(md).toContain('**engine.rss** grows');
    expect(md).toContain('Looks off at');
    expect(md).not.toContain('undefined');
  });

  it('sums code runs and bolds the ones the engine failed', () => {
    const run = (extra: Record<string, unknown>) => ({
      runs: 2,
      outcomes: { ok: 1, timeout: 1 },
      purposes: { home: 2 },
      calls: 5,
      failedCalls: 1,
      refusedCalls: 1,
      maxCalls: 4,
      totalMs: 3000,
      maxMs: 2500,
      maxStartMs: 60,
      totalStartMs: 100,
      waitMs: 4000,
      cut: 0,
      maxConcurrent: 1,
      ...extra,
    });
    const records = [
      sample(0, { codeRuns: run({}) }),
      sample(1),
      sample(2, { codeRuns: run({ outcomes: { ok: 2 }, maxStartMs: 1500, maxConcurrent: 2 }) }),
    ];
    const s = summarize(records, base, base + 180_000);
    expect(s.codeRuns).toMatchObject({
      runs: 4,
      outcomes: { ok: 3, timeout: 1 },
      purposes: { home: 4 },
      calls: 10,
      maxCalls: 4,
      avgMs: 1500,
      avgStartMs: 50,
      maxStartMs: 1500,
      maxConcurrent: 2,
      failed: 1,
      slowStart: true,
    });
    const md = summaryMarkdown(s);
    expect(md).toContain('## Code runs');
    expect(md).toContain('**1 the engine failed.**');
    expect(md).toContain('**1500 ms**');
    expect(md).not.toContain('undefined');
    expect(summarize([sample(0)], base, base + 1).codeRuns).toBeNull();
    expect(summaryMarkdown(summarize([sample(0)], base, base + 60_000))).toContain('## Code runs\n\n- None.');
  });

  it('says so when there are no samples', () => {
    const md = summaryMarkdown(summarize([], base, base + 1));
    expect(md).toContain('No samples in this window');
  });
});
