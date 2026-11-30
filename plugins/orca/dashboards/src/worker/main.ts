// Strukt Dashboards for Orca: the worker. It reads each project's `.strukt/dashboards/` files
// with Strukt's spec parser, connects to the project's data connections (`.strukt/mcp.json`: MCP
// servers by command or URL, and API sources) with Strukt's own connection code, runs sources
// under Strukt's safety rules, and works out each widget's rows with Strukt's read, template and
// transform code. The editor frame draws and builds dashboards with Strukt's UI kit and builder.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OrcaWorkerApi } from 'orca/worker';
import {
  bindDataVars,
  effectiveVars,
  FIX_LABELS,
  refreshMs,
  safeParseDashboardSpec,
  type DashboardRow,
  type DashboardSource,
  type DashboardSpec,
  type ProjectMcpServer,
  type SourceProblem,
  type WidgetResult,
} from '@strukt/shared';
import { vmPatternRunner } from '@strukt/core/dashboards/pattern';
import { readResult, shapeRows } from '@strukt/core/dashboards/read';
import { transform } from '@strukt/core/dashboards/transforms';
import { expandArgs } from '@strukt/core/dashboards/templates';
import { callIdOf } from '@strukt/core/dashboards/views';
import { createConnections } from './connections';
import { createAi } from './ai';
import { cliModelReader } from './model';
import type { DashboardBuilderDeps } from '@strukt/core/dashboards/builder';
import { isReady } from '../protocol';
import type { ConnectionInput, DashboardEntry, DashboardView, PendingCall, ServerView } from '../protocol';

/** Where the worker keeps its data, read when it starts (tests point it elsewhere). */
const dataDir = () =>
  process.env.STRUKT_ORCA_DATA
    ? join(process.env.STRUKT_ORCA_DATA, 'dashboards')
    : join(homedir(), 'Library', 'Application Support', 'strukt-orca', 'dashboards');
const TICK_MS = 15_000;
/** The plugin's folder (dist/worker.mjs is in it), for the builder's MCP server script. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

interface Fetched {
  rows: DashboardRow[];
  updatedAt: number | null;
  truncated?: boolean;
  error?: string;
  problem?: SourceProblem;
  /** The call is waiting on you; it never ran. */
  pending?: PendingCall['kind'];
  /** When it was last tried, so a failing call is retried at most once a minute. */
  triedAt?: number;
}

type Tool = {
  name: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  description?: string;
  inputSchema?: unknown;
};

const problem = (kind: SourceProblem['kind'], reason: string, fix: SourceProblem['fix']): SourceProblem => ({
  kind,
  reason,
  fix,
  fixLabel: FIX_LABELS[fix],
});
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);
const signatureOf = (t: Tool) =>
  JSON.stringify({ d: t.description ?? '', s: t.inputSchema ?? null, a: t.annotations ?? null });
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'dashboard';

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const log = (m: string) => orca.log(m);
  const DATA = dataDir();
  const CACHE_FILE = join(DATA, 'rows.json');
  mkdirSync(DATA, { recursive: true });
  // A sign-in opens in your default browser; the consent page comes back to a loopback address.
  const openUrl = async (url: string) => {
    if (!/^https?:\/\//.test(url)) throw new Error('That sign-in page isn’t a web address.');
    await promisify(execFile)('/usr/bin/open', [url], { timeout: 10_000 });
  };
  const connections = createConnections(orca.secrets, log, openUrl);
  const modelReader = cliModelReader(log);

  // ------------------------------------------------------------------ state
  const fetched = new Map<string, Fetched>();
  const inFlight = new Set<string>();
  /** Dashboards someone looked at, refreshed on their schedule: key projectId|specId. */
  const active = new Map<string, { projectId: string; spec: DashboardSpec; seenAt: number }>();
  try {
    const saved = JSON.parse(readFileSync(CACHE_FILE, 'utf8')) as Record<string, Fetched>;
    for (const [k, v] of Object.entries(saved)) if (!v.pending) fetched.set(k, v);
  } catch {
    // First run.
  }
  let saveTimer: NodeJS.Timeout | null = null;
  const save = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      writeFileSync(
        CACHE_FILE,
        JSON.stringify(Object.fromEntries([...fetched].filter(([, v]) => !v.pending))),
      );
    }, 1000);
  };
  // Only real changes reach the panels and editors, at most four times a second.
  let changeTimer: NodeJS.Timeout | null = null;
  const changed = () => {
    if (changeTimer) return;
    changeTimer = setTimeout(() => {
      changeTimer = null;
      orca.panels.post('dash.changed', { at: Date.now() });
    }, 250);
  };

  /** Calls you confirmed, by project, call and the tool's definition (a changed tool asks again). */
  const approvals = async () => ((await orca.storage.get('approvals')) as Record<string, true> | null) ?? {};
  const approvalKey = (projectId: string, callId: string, signature: string) =>
    hash(`${projectId}|${callId}|${signature}`);

  // ------------------------------------------------------------------ projects and files
  /** Project id → its folder, from the last project list (the builder's file reads are synchronous). */
  const projectPaths = new Map<string, string>();
  /**
   * The workspace in focus for each project (from the panel, and from a dashboard tab): its folder
   * is the one read and written, so dashboards and connections follow the branch you're on. A
   * project with none in focus uses its main folder.
   */
  const focused = new Map<string, { workspaceId: string; path: string }>();
  async function projects() {
    const { projects } = await orca.host.call('project.list');
    const out = projects
      .filter((p) => !p.hidden && p.hostId === 'local')
      .map((p) => {
        const f = focused.get(p.id);
        return f && existsSync(f.path) ? { ...p, path: f.path } : p;
      });
    for (const p of out) projectPaths.set(p.id, p.path);
    return out;
  }
  /** A project, read from one workspace's folder when given (a dashboard tab stays on its branch). */
  const projectById = async (id: string, workspaceId?: string | null) => {
    const p = (await projects()).find((x) => x.id === id);
    if (!p) throw new Error('That project isn’t open in Orca.');
    if (workspaceId) {
      const { workspaces } = await orca.host.call('workspace.list');
      const w = workspaces.find((x) => x.id === workspaceId && x.projectId === id);
      if (w && existsSync(w.path)) return { ...p, path: w.path };
    }
    return p;
  };

  /** Strukt's own name for a dashboard file: `.strukt/dashboards/<id>.json`, the id in lowercase with dashes. */
  const STRUKT_NAME = /^[a-z0-9][a-z0-9-]{0,47}\.json$/;
  const isLegacy = (file: string) => !STRUKT_NAME.test(file.split('/').pop() ?? '');

  function dashboardFiles(root: string): string[] {
    const dir = join(root, '.strukt', 'dashboards');
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => `.strukt/dashboards/${f}`);
  }

  function parse(text: string): { spec: DashboardSpec | null; issues: string[] } {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      return { spec: null, issues: [`It isn't valid JSON: ${(e as Error).message}`] };
    }
    const r = safeParseDashboardSpec(raw);
    if (r.success) return { spec: r.data as DashboardSpec, issues: [] };
    return {
      spec: null,
      issues: r.error.issues.slice(0, 6).map((i) => `${i.path.join('.') || 'The dashboard'}: ${i.message}`),
    };
  }

  /** Which project a dashboard belongs to: the focused workspace's, else the one whose files hold its id. */
  async function projectFor(spec: DashboardSpec, workspaceId?: string | null) {
    const ps = await projects();
    if (workspaceId) {
      const { workspaces } = await orca.host.call('workspace.list');
      const ws = workspaces.find((w) => w.id === workspaceId);
      const p = ps.find((x) => x.id === ws?.projectId);
      if (p && ws) return { ...p, path: ws.path };
    }
    for (const p of ps)
      for (const f of dashboardFiles(p.path)) {
        try {
          if (parse(readFileSync(join(p.path, f), 'utf8')).spec?.id === spec.id) return p;
        } catch {
          // Unreadable file: skip.
        }
      }
    return null;
  }

  async function serversOf(projectId: string, root: string): Promise<ServerView[]> {
    try {
      return (await connections.list(projectId, root)).map((c) => ({
        id: c.id,
        displayName: c.title,
        usable: isReady(c),
      }));
    } catch {
      return [];
    }
  }

  // ------------------------------------------------------------------ sources
  const sourceKey = (projectId: string, s: DashboardSource) => `${projectId}|${callIdOf(s)}`;

  /** Runs one call: Strukt's read of the result into rows. */
  async function runCall(
    projectId: string,
    root: string,
    spec: DashboardSpec | null,
    s: DashboardSource,
    vars?: Record<string, unknown>,
  ) {
    const { conn } = await connections.connect(projectId, root, s.server);
    const args = expandArgs(s.args, {
      now: Date.now(),
      vars: (vars as Record<string, string>) ?? (spec ? effectiveVars(spec, null) : {}),
    });
    let result: Awaited<ReturnType<typeof conn.callTool>> | Awaited<ReturnType<typeof conn.readResource>>;
    try {
      result = s.tool ? await conn.callTool(s.tool, args) : await conn.readResource(s.resource!);
    } catch (e) {
      // The server went away (it crashed, or the network dropped): the next try connects again.
      await connections.drop(projectId, s.server);
      throw e;
    }
    if ('isError' in result && result.isError)
      throw new Error(result.text.slice(0, 200) || 'The call failed.');
    if (s.read.from === 'model') {
      // Unstructured text: Claude reads it into the fields the spec names (only when it changed).
      const out = await modelReader.read({
        fields: s.read.fields,
        result: {
          text: result.text,
          ...(result.structured !== undefined ? { structured: result.structured } : {}),
        },
        what: s.tool ?? s.resource ?? 'source',
        projectId,
      });
      return { rows: shapeRows(s, out.rows), truncated: out.truncated };
    }
    const read = readResult(
      s.read,
      { text: result.text, ...(result.structured !== undefined ? { structured: result.structured } : {}) },
      s.tool ?? s.resource ?? 'source',
      vmPatternRunner,
    );
    if (!read.ok) throw Object.assign(new Error(read.error), { invalid: true });
    return { rows: shapeRows(s, read.rows), truncated: read.truncated };
  }

  async function toolOf(projectId: string, root: string, s: DashboardSource): Promise<Tool | undefined> {
    const { tools } = await connections.connect(projectId, root, s.server);
    return tools.find((t) => t.name === s.tool) as Tool | undefined;
  }

  /**
   * Runs one source under Strukt's rules: a tool marked destructive is never called; a read-only
   * one runs once you confirmed it; an unmarked one only after you allowed that exact call.
   */
  async function refreshSource(
    projectId: string,
    root: string,
    spec: DashboardSpec,
    s: DashboardSource,
  ): Promise<void> {
    const key = sourceKey(projectId, s);
    if (inFlight.has(key)) return;
    inFlight.add(key);
    const prev = fetched.get(key);
    const before = JSON.stringify({ ...(prev ?? {}), triedAt: 0 });
    const triedAt = Date.now();
    const keep = (p: Partial<Fetched>) =>
      fetched.set(key, { rows: prev?.rows ?? [], updatedAt: prev?.updatedAt ?? null, triedAt, ...p });
    try {
      let tool: Tool | undefined;
      try {
        tool = s.tool ? await toolOf(projectId, root, s) : undefined;
      } catch (e) {
        const msg = (e as Error).message;
        return void keep({
          problem: problem(
            /Needs /.test(msg) ? 'not_connected' : 'unavailable',
            msg,
            /Needs /.test(msg) ? 'connect' : 'refresh',
          ),
          error: msg,
        });
      }
      if (s.tool && !tool)
        return void keep({
          problem: problem('changed', `${s.server} has no tool named ${s.tool}.`, 'change'),
          error: 'Tool not found',
        });
      if (tool?.annotations?.destructiveHint === true)
        return void keep({
          problem: problem('refused', `${s.tool} can change things, so dashboards never call it.`, 'change'),
          error: 'Never called',
        });
      if (tool && !(await approvals())[approvalKey(projectId, callIdOf(s), signatureOf(tool))]) {
        const marked = tool.annotations?.readOnlyHint === true;
        return void fetched.set(key, {
          rows: [],
          updatedAt: null,
          triedAt,
          pending: marked ? 'review' : 'unmarked',
          problem: marked
            ? problem('needs_approval', 'Confirm this dashboard’s calls before they run.', 'review-calls')
            : problem(
                'unmarked',
                `${s.tool} isn't marked read-only. Allow this exact call to run it.`,
                'review-call',
              ),
          error: 'Waiting for you',
        });
      }
      const r = await runCall(projectId, root, spec, s);
      fetched.set(key, {
        rows: r.rows,
        updatedAt: Date.now(),
        triedAt,
        ...(r.truncated ? { truncated: true } : {}),
      });
    } catch (e) {
      const err = e as Error & { invalid?: boolean };
      keep({
        problem: problem(
          err.invalid ? 'invalid_response' : 'failed',
          err.message,
          err.invalid ? 'change' : 'refresh',
        ),
        error: err.message,
      });
    } finally {
      inFlight.delete(key);
      if (JSON.stringify({ ...(fetched.get(key) ?? {}), triedAt: 0 }) !== before) {
        save();
        changed();
      }
    }
  }

  async function refreshDashboard(projectId: string, root: string, spec: DashboardSpec, force: boolean) {
    const now = Date.now();
    await Promise.all(
      Object.values(spec.sources).map((s) => {
        const f = fetched.get(sourceKey(projectId, s));
        const every = refreshMs(s.refresh ?? spec.refresh);
        const lastTry = f?.triedAt ?? 0;
        const due =
          force ||
          !f ||
          (!f.pending && !f.problem && (!f.updatedAt || now - f.updatedAt >= every)) ||
          (!f.pending &&
            f.problem !== undefined &&
            f.problem.fix !== 'change' &&
            now - lastTry >= Math.min(every, 60_000));
        return due ? refreshSource(projectId, root, spec, s) : undefined;
      }),
    );
  }

  // ------------------------------------------------------------------ widgets
  function resultsOf(projectId: string, spec: DashboardSpec): Record<string, WidgetResult> {
    const vars = effectiveVars(spec, null);
    const rowsBySource: Record<string, DashboardRow[]> = {};
    const meta: Record<string, Fetched | undefined> = {};
    for (const [id, s] of Object.entries(spec.sources)) {
      const f = fetched.get(sourceKey(projectId, s));
      meta[id] = f;
      if (f?.updatedAt) rowsBySource[id] = f.rows;
    }
    const out: Record<string, WidgetResult> = {};
    for (const w of spec.widgets) {
      if (!('data' in w) || !w.data) continue;
      const data = w.data;
      const used = [
        ...(data.merge ? data.merge.map((m) => m.source) : [data.source!]),
        ...(data.join ? [data.join.source] : []),
      ];
      const first = used.map((id) => meta[id]).find((f) => f?.problem);
      const ready = used.every((id) => rowsBySource[id]);
      let rows: DashboardRow[] = [];
      let truncated = false;
      if (ready)
        try {
          const t = transform(bindDataVars(data, vars), rowsBySource);
          rows = t.rows;
          truncated = t.truncated;
        } catch {
          // Shown as the widget's error below.
        }
      const times = used.map((id) => meta[id]?.updatedAt ?? 0).filter(Boolean);
      const updatedAt = times.length ? Math.min(...times) : undefined;
      // Stale against the slowest of its own sources' refresh, not the dashboard's default.
      const every = Math.max(...used.map((id) => refreshMs(spec.sources[id]?.refresh ?? spec.refresh)));
      out[w.id] = {
        rows,
        ...(updatedAt ? { updatedAt } : {}),
        ...(updatedAt && Date.now() - updatedAt > every * 3 ? { stale: true } : {}),
        ...(first?.problem ? { problem: first.problem, error: first.problem.reason } : {}),
        ...(truncated || used.some((id) => meta[id]?.truncated) ? { truncated: true } : {}),
      };
    }
    return out;
  }

  function pendingOf(projectId: string, spec: DashboardSpec): PendingCall[] {
    return Object.entries(spec.sources).flatMap(([id, s]) => {
      const f = fetched.get(sourceKey(projectId, s));
      return f?.pending
        ? [
            {
              callId: callIdOf(s),
              source: id,
              server: s.server,
              tool: s.tool ?? s.resource ?? '',
              kind: f.pending,
            },
          ]
        : [];
    });
  }

  // ------------------------------------------------------------------ requests: dashboards
  orca.panels.handle('dash.view', async ({ text, workspaceId }): Promise<DashboardView> => {
    const { spec, issues } = parse(text);
    const empty = { results: {}, pending: [], servers: [], refreshing: false };
    if (!spec) return { ok: false, issues, spec: null, projectId: null, projectName: null, ...empty };
    const p = await projectFor(spec, workspaceId);
    if (!p)
      return {
        ok: false,
        issues: ['Open this dashboard from a project Orca knows, so its connections can be found.'],
        spec,
        projectId: null,
        projectName: null,
        ...empty,
      };
    active.set(`${p.id}|${spec.id}`, { projectId: p.id, spec, seenAt: Date.now() });
    void refreshDashboard(p.id, p.path, spec, false);
    return {
      ok: true,
      issues: [],
      spec,
      results: resultsOf(p.id, spec),
      pending: pendingOf(p.id, spec),
      projectId: p.id,
      projectName: p.name,
      servers: await serversOf(p.id, p.path),
      refreshing: Object.values(spec.sources).some((s) => inFlight.has(sourceKey(p.id, s))),
    };
  });

  orca.panels.handle('dash.refresh', async ({ text, workspaceId }) => {
    const { spec } = parse(text);
    const p = spec ? await projectFor(spec, workspaceId) : null;
    if (spec && p) await refreshDashboard(p.id, p.path, spec, true);
    return { ok: true as const };
  });

  orca.panels.handle('dash.allow', async ({ text, workspaceId, callIds }) => {
    const { spec } = parse(text);
    const p = spec ? await projectFor(spec, workspaceId) : null;
    if (!spec || !p) return { ok: true as const };
    const a = await approvals();
    for (const s of Object.values(spec.sources)) {
      if (!callIds.includes(callIdOf(s)) || !s.tool) continue;
      const tool = await toolOf(p.id, p.path, s).catch(() => undefined);
      if (!tool || tool.annotations?.destructiveHint === true) continue;
      a[approvalKey(p.id, callIdOf(s), signatureOf(tool))] = true;
    }
    await orca.storage.set('approvals', a);
    await refreshDashboard(p.id, p.path, spec, true);
    return { ok: true as const };
  });

  orca.panels.handle('dash.list', async () => {
    const out: DashboardEntry[] = [];
    for (const p of await projects())
      for (const file of dashboardFiles(p.path)) {
        const { spec, issues } = parse(readFileSync(join(p.path, file), 'utf8'));
        const times = spec
          ? Object.values(spec.sources)
              .map((s) => fetched.get(sourceKey(p.id, s))?.updatedAt ?? 0)
              .filter(Boolean)
          : [];
        const waiting = spec ? pendingOf(p.id, spec).length : 0;
        out.push({
          projectId: p.id,
          projectName: p.name,
          file,
          id: spec?.id ?? file,
          title: spec?.title ?? file.split('/').pop()!,
          valid: Boolean(spec),
          problem: issues[0] ?? null,
          updatedAt: times.length ? Math.min(...times) : null,
          waiting,
          legacy: isLegacy(file),
          widgets: spec?.widgets.length ?? 0,
          sources: spec ? Object.keys(spec.sources).length : 0,
        });
      }
    return { dashboards: out };
  });

  /**
   * Opens a dashboard in Orca's editor area. A file in Strukt's layout (`.strukt/dashboards/<id>.json`)
   * opens through a small opener in `.strukt/local/dashboards/` (kept out of git), since Orca picks
   * an editor by file ending: the editor then reads and writes the real file through the worker, so
   * the Strukt app and Orca share the same file. An older `*.dashboard.json` opens directly.
   */
  async function openFile(projectId: string, file: string, workspaceId?: string | null) {
    const p = await projectById(projectId, workspaceId);
    const { workspaces } = await orca.host.call('workspace.list');
    const ws =
      workspaces.find((w) => w.projectId === projectId && w.path === p.path) ??
      workspaces.find((w) => w.projectId === projectId);
    if (!ws) return { opened: false, message: 'Open the project in Orca first.' };
    await orca.host.call('workspace.open', { workspaceId: ws.id });
    let path = file;
    if (!isLegacy(file)) {
      const id = file
        .split('/')
        .pop()!
        .replace(/\.json$/, '');
      const gi = join(ws.path, '.strukt', '.gitignore');
      if (!existsSync(gi))
        writeFileSync(
          gi,
          "# Written by Strukt. Everything here is shared project config except local/.\n# Notes, briefs, tickets and proofs stay on this Mac; secrets stay in each Mac's Keychain.\nlocal/\n",
        );
      path = `.strukt/local/dashboards/${id}.strukt-dashboard`;
      mkdirSync(join(ws.path, '.strukt', 'local', 'dashboards'), { recursive: true });
      writeFileSync(
        join(ws.path, path),
        `${JSON.stringify({ projectId, workspaceId: ws.id, file, note: 'Opens the dashboard in Orca. The dashboard itself is the file above.' }, null, 2)}\n`,
      );
    }
    try {
      await orca.host.call('editor.open', { workspaceId: ws.id, path });
    } catch {
      await orca.host.call('editor.open', { workspaceId: ws.id, path: join(ws.path, path) });
    }
    return { opened: true, message: '' };
  }

  /** The dashboard file of a project, read for the editor. */
  orca.panels.handle('dash.read', async ({ projectId, file, workspaceId }) => {
    const p = await projectById(projectId, workspaceId);
    if (!/^\.strukt\/dashboards\/[^/]+\.json$/.test(file)) throw new Error('Not a dashboard file.');
    return { text: readFileSync(join(p.path, file), 'utf8') };
  });
  /** Saves the editor's change to the dashboard file, checked with Strukt's parser first. */
  orca.panels.handle('dash.write', async ({ projectId, file, text, workspaceId }) => {
    const p = await projectById(projectId, workspaceId);
    if (!/^\.strukt\/dashboards\/[^/]+\.json$/.test(file)) throw new Error('Not a dashboard file.');
    const { spec, issues } = parse(text);
    if (!spec) throw new Error(issues[0] ?? 'That isn’t a dashboard.');
    writeFileSync(join(p.path, file), text.endsWith('\n') ? text : `${text}\n`);
    changed();
    return { ok: true as const };
  });
  /**
   * A committed dashboard is shared with everyone on the repo, so a structural change to it can go
   * into its own workspace and be reviewed like code (ADR 0032), as in Strukt for Mac.
   */
  const git = promisify(execFile);
  orca.panels.handle('dash.committed', async ({ projectId, file, workspaceId }) => {
    const main = (await projects()).find((x) => x.id === projectId);
    const p = await projectById(projectId, workspaceId);
    if (!/^\.strukt\/dashboards\/[^/]+\.json$/.test(file)) return { committed: false, mainFolder: true };
    const committed = await git('git', ['-C', p.path, 'ls-files', '--error-unmatch', file], {
      timeout: 10_000,
    }).then(
      () => true,
      () => false,
    );
    const { workspaces } = await orca.host.call('workspace.list');
    const ws = workspaceId ? workspaces.find((w) => w.id === workspaceId) : null;
    return { committed, mainFolder: !ws || ws.kind !== 'worktree' || ws.path === main?.path };
  });
  orca.panels.handle('dash.branch', async ({ projectId, file, text, workspaceId }) => {
    if (!/^\.strukt\/dashboards\/[^/]+\.json$/.test(file)) throw new Error('Not a dashboard file.');
    const { spec, issues } = parse(text);
    if (!spec) throw new Error(issues[0] ?? 'That isn’t a dashboard.');
    const from = await projectById(projectId, workspaceId);
    const base = (
      await git('git', ['-C', from.path, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 10_000 }).catch(
        () => null,
      )
    )?.stdout.trim();
    const name = `dashboard-${spec.id}`;
    const made = await orca.host.call('workspace.create', {
      projectId,
      name,
      ...(base && base !== 'HEAD' ? { baseBranch: base } : {}),
      open: false,
    });
    // Orca lists the new worktree once its folder exists.
    let ws: { id: string; path: string } | undefined;
    for (let i = 0; i < 40 && !ws; i++) {
      const { workspaces } = await orca.host.call('workspace.list');
      ws = workspaces.find((w) => w.id === made.workspaceId && existsSync(w.path));
      if (!ws) await new Promise((r) => setTimeout(r, 250));
    }
    if (!ws)
      throw new Error('Orca made the workspace, but its folder isn’t ready yet. Open it from the sidebar.');
    mkdirSync(join(ws.path, '.strukt', 'dashboards'), { recursive: true });
    writeFileSync(join(ws.path, file), text.endsWith('\n') ? text : `${text}\n`);
    focused.set(projectId, { workspaceId: ws.id, path: ws.path });
    await openFile(projectId, file, ws.id);
    changed();
    return { workspaceId: ws.id, name };
  });

  /** Renames an older `*.dashboard.json` to Strukt's `<id>.json`, so the Strukt app reads it too. */
  orca.panels.handle('dash.migrate', async ({ projectId, file }) => {
    const p = await projectById(projectId);
    if (!isLegacy(file)) return { file };
    const dir = join(p.path, '.strukt', 'dashboards');
    const { spec } = parse(readFileSync(join(p.path, file), 'utf8'));
    const base = slug(
      spec?.id ??
        file
          .split('/')
          .pop()!
          .replace(/\.dashboard\.json$|\.json$/, ''),
    );
    let id = base;
    for (let n = 2; existsSync(join(dir, `${id}.json`)); n++) id = `${base}-${n}`;
    renameSync(join(p.path, file), join(dir, `${id}.json`));
    changed();
    return { file: `.strukt/dashboards/${id}.json` };
  });
  orca.panels.handle('dash.open', async ({ projectId, file, workspaceId }) =>
    openFile(projectId, file, workspaceId),
  );

  /** A new dashboard file in the project, opened in the editor to build it there. */
  orca.panels.handle('dash.create', async ({ projectId, title }) => {
    const p = await projectById(projectId);
    const dir = join(p.path, '.strukt', 'dashboards');
    mkdirSync(dir, { recursive: true });
    let id = slug(title);
    for (let n = 2; existsSync(join(dir, `${id}.json`)); n++) id = `${slug(title)}-${n}`;
    const spec = { version: 1, id, title: title.trim() || 'New dashboard', sources: {}, widgets: [] };
    const file = `.strukt/dashboards/${id}.json`;
    writeFileSync(join(p.path, file), `${JSON.stringify(spec, null, 2)}\n`);
    changed();
    return { ...(await openFile(projectId, file)), file };
  });

  // ------------------------------------------------------------------ requests: builder
  orca.panels.handle('dash.tools', async ({ projectId, serverId }) => {
    try {
      const p = await projectById(projectId);
      const { tools } = await connections.connect(projectId, p.path, serverId);
      return { tools, error: null };
    } catch (e) {
      return { tools: [], error: (e as Error).message };
    }
  });

  /** Runs a source once for the builder. Only tools marked read-only are sampled, as in Strukt. */
  orca.panels.handle('dash.test', async ({ projectId, source, vars }) => {
    const started = Date.now();
    try {
      const p = await projectById(projectId);
      if (source.tool) {
        const tool = await toolOf(projectId, p.path, source);
        if (!tool) return { rows: [], ms: 0, error: `${source.server} has no tool named ${source.tool}.` };
        if (tool.annotations?.readOnlyHint !== true || tool.annotations.destructiveHint === true)
          return {
            rows: [],
            ms: 0,
            error:
              'This tool isn’t marked read-only, so it isn’t run to test it. Allow the call on the dashboard instead.',
          };
      }
      const r = await runCall(projectId, p.path, null, source, vars);
      return {
        rows: r.rows.slice(0, 50),
        ms: Date.now() - started,
        ...(r.truncated ? { truncated: true } : {}),
        error: null,
      };
    } catch (e) {
      return { rows: [], ms: Date.now() - started, error: (e as Error).message };
    }
  });

  // ------------------------------------------------------------------ requests: connections
  orca.panels.handle('proj.list', async () => ({
    projects: (await projects()).map((p) => ({ id: p.id, name: p.name })),
  }));
  /** The project of a workspace (the one in focus), so the panel can lead with it. */
  orca.panels.handle('proj.of', async ({ workspaceId }) => {
    if (!workspaceId) return { projectId: null, projectName: null, workspaceName: null };
    const { workspaces } = await orca.host.call('workspace.list');
    const w = workspaces.find((x) => x.id === workspaceId);
    if (w?.projectId) {
      const before = focused.get(w.projectId)?.path;
      focused.set(w.projectId, { workspaceId: w.id, path: w.path });
      if (before !== w.path) changed();
    }
    const p = w?.projectId ? (await projects()).find((x) => x.id === w.projectId) : undefined;
    return { projectId: p?.id ?? null, projectName: p?.name ?? null, workspaceName: w?.name ?? null };
  });

  orca.panels.handle('conn.list', async ({ projectId }) => {
    try {
      const p = await projectById(projectId);
      return { connections: await connections.list(projectId, p.path), error: null };
    } catch (e) {
      return { connections: [], error: (e as Error).message };
    }
  });

  orca.panels.handle('conn.signIn', async ({ projectId, id }) => {
    const p = await projectById(projectId);
    await connections.signIn(p.id, p.path, id);
    changed();
    return { ok: true as const };
  });
  orca.panels.handle('conn.signOut', async ({ projectId, id }) => {
    await connections.signOut(projectId, id);
    changed();
    return { ok: true as const };
  });
  orca.panels.handle('conn.save', async ({ projectId, id, input }) => {
    const p = await projectById(projectId);
    const { entry, values } = entryOf(input);
    const taken = connections.read(p.path);
    const base =
      slug(input.title)
        .replace(/^[^a-z]+/, '')
        .slice(0, 36) || 'source';
    let key = id || base;
    if (!id) for (let n = 2; taken[key]; n++) key = `${base}-${n}`;
    await connections.save(projectId, p.path, key, entry, values);
    changed();
    return { ok: true as const, id: key };
  });

  orca.panels.handle('conn.remove', async ({ projectId, id }) => {
    const p = await projectById(projectId);
    await connections.remove(projectId, p.path, id);
    changed();
    return { ok: true as const };
  });

  orca.panels.handle('conn.check', async ({ projectId, id, allow }) => {
    try {
      const p = await projectById(projectId);
      const r = await connections.check(projectId, p.path, id, allow === true);
      changed();
      return { ok: true, message: `Connected. ${r.tools} tool${r.tools === 1 ? '' : 's'}.`, tools: r.names };
    } catch (e) {
      return { ok: false, message: (e as Error).message, tools: [] };
    }
  });

  orca.panels.handle('conn.secret', async ({ projectId, id, name, value }) => {
    const p = await projectById(projectId);
    const entry = connections.read(p.path)[id];
    if (!entry) throw new Error('No such connection.');
    // A secret for an entry the repo wrote doesn't allow it: that's Test, after you read it.
    await connections.save(projectId, p.path, id, entry, { [name]: value }, false);
    changed();
    return { ok: true as const };
  });

  // ------------------------------------------------------------------ building with AI
  /**
   * What Strukt's dashboard builder needs (core/dashboards/builder.ts), from this plugin under the
   * same rules as Strukt's engine: a destructive tool is never called, one not marked read-only
   * only after you allowed that exact call, and nothing refreshes until you confirmed it.
   */
  const builderService: DashboardBuilderDeps = {
    dashboards: {
      async test({ projectId, source, vars, raw }) {
        if (projectId === null)
          return {
            rows: [],
            truncated: false,
            error: 'App dashboards come with the Strukt app.',
            refused: true,
          };
        try {
          const p = await projectById(projectId);
          if (source.tool) {
            const tool = await toolOf(p.id, p.path, source);
            if (!tool)
              return {
                rows: [],
                truncated: false,
                error: `${source.server} has no tool named ${source.tool}.`,
                refused: true,
              };
            if (tool.annotations?.destructiveHint === true)
              return {
                rows: [],
                truncated: false,
                error: `${source.tool} can change things, so it is never called.`,
                refused: true,
              };
            const allowed = (await approvals())[approvalKey(p.id, callIdOf(source), signatureOf(tool))];
            if (tool.annotations?.readOnlyHint !== true && !allowed)
              return {
                rows: [],
                truncated: false,
                error: `${source.tool} isn't marked read-only, so it is sampled only after you allow this exact call on the dashboard.`,
                refused: true,
                unmarked: true,
              };
          }
          const { conn } = await connections.connect(p.id, p.path, source.server);
          const args = expandArgs(source.args, {
            now: Date.now(),
            vars: (vars as Record<string, string>) ?? {},
          });
          const result = source.tool
            ? await conn.callTool(source.tool, args)
            : await conn.readResource(source.resource!);
          const rawResult = {
            text: result.text,
            ...(result.structured !== undefined ? { structured: result.structured } : {}),
          };
          if ('isError' in result && result.isError)
            return {
              rows: [],
              truncated: false,
              error: result.text.slice(0, 200) || 'The call failed.',
              ...(raw ? { raw: rawResult } : {}),
            };
          const read = readResult(
            source.read,
            rawResult,
            source.tool ?? source.resource ?? 'source',
            vmPatternRunner,
          );
          if (!read.ok)
            return { rows: [], truncated: false, error: read.error, ...(raw ? { raw: rawResult } : {}) };
          return {
            rows: shapeRows(source, read.rows),
            truncated: read.truncated,
            error: null,
            ...(raw ? { raw: rawResult } : {}),
          };
        } catch (e) {
          return { rows: [], truncated: false, error: (e as Error).message };
        }
      },
      async approve({ projectId, dashboardId }) {
        const out = {
          approved: [] as string[],
          refused: [] as { source: string; reason: string }[],
          waiting: [] as string[],
        };
        if (!projectId) return out;
        const p = await projectById(projectId);
        const spec = specFile(p.path, dashboardId);
        if (!spec) throw new Error('That dashboard can’t be read.');
        const a = await approvals();
        for (const [id, s] of Object.entries(spec.sources)) {
          if (!s.tool) {
            out.approved.push(id);
            continue;
          }
          const tool = await toolOf(p.id, p.path, s).catch(() => undefined);
          if (!tool) out.refused.push({ source: id, reason: `${s.server} has no tool named ${s.tool}` });
          else if (tool.annotations?.destructiveHint === true)
            out.refused.push({ source: id, reason: `${s.tool} can change things` });
          else if (tool.annotations?.readOnlyHint !== true) out.waiting.push(id);
          else {
            a[approvalKey(p.id, callIdOf(s), signatureOf(tool))] = true;
            out.approved.push(id);
          }
        }
        await orca.storage.set('approvals', a);
        return out;
      },
      async tools({ projectId, serverId }) {
        if (!projectId) throw new Error('App dashboards come with the Strukt app.');
        const p = await projectById(projectId);
        const { tools } = await connections.connect(p.id, p.path, serverId);
        return tools as never;
      },
      async seed({ projectId, dashboardId, rows, sampledAt }) {
        const seeded: string[] = [];
        if (!projectId) return { seeded };
        const p = await projectById(projectId);
        const spec = specFile(p.path, dashboardId);
        if (!spec) return { seeded };
        for (const [id, r] of Object.entries(rows)) {
          const s = spec.sources[id];
          if (s && !fetched.get(sourceKey(p.id, s))?.updatedAt) {
            fetched.set(sourceKey(p.id, s), { rows: [...r], updatedAt: sampledAt });
            seeded.push(id);
          }
        }
        save();
        changed();
        return { seeded };
      },
      async refresh({ projectId, dashboardId }) {
        if (!projectId) return undefined as never;
        const p = await projectById(projectId);
        const spec = specFile(p.path, dashboardId);
        if (spec) await refreshDashboard(p.id, p.path, spec, true);
        return undefined as never;
      },
    },
    files: {
      get: (projectId, id) => {
        if (!projectId) return null;
        const p = projectPaths.get(projectId);
        return p ? specFile(p, id) : null;
      },
      save: (projectId, raw) => {
        if (!projectId) throw new Error('App dashboards come with the Strukt app.');
        const root = projectPaths.get(projectId);
        if (!root) throw new Error('That project isn’t open in Orca.');
        const { spec, issues } = parse(JSON.stringify(raw));
        if (!spec) throw new Error(issues.join('\n') || 'That isn’t a dashboard.');
        const dir = join(root, '.strukt', 'dashboards');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${spec.id}.json`), `${JSON.stringify(raw, null, 2)}\n`);
        changed();
        return spec;
      },
    },
  };
  /** A project's dashboard by id, from `.strukt/dashboards/<id>.json`. */
  function specFile(root: string, id: string): DashboardSpec | null {
    const file = join(root, '.strukt', 'dashboards', `${id}.json`);
    return existsSync(file) ? parse(readFileSync(file, 'utf8')).spec : null;
  }

  /** Opens a build session's view (its plan card) in Orca's editor area, through an opener. */
  async function openSession(projectId: string, sessionId: string) {
    const p = await projectById(projectId);
    const { workspaces } = await orca.host.call('workspace.list');
    const ws =
      workspaces.find((w) => w.projectId === projectId && w.path === p.path) ??
      workspaces.find((w) => w.projectId === projectId);
    if (!ws) return { opened: false, message: 'Open the project in Orca first.' };
    const path = `.strukt/local/dashboards/build-${sessionId}.strukt-dashboard`;
    mkdirSync(join(ws.path, '.strukt', 'local', 'dashboards'), { recursive: true });
    const gi = join(ws.path, '.strukt', '.gitignore');
    if (!existsSync(gi))
      writeFileSync(
        gi,
        "# Written by Strukt. Everything here is shared project config except local/.\n# Notes, briefs, tickets and proofs stay on this Mac; secrets stay in each Mac's Keychain.\nlocal/\n",
      );
    writeFileSync(
      join(ws.path, path),
      `${JSON.stringify({ projectId, session: sessionId, note: 'Opens a dashboard being built with AI in Orca.' }, null, 2)}\n`,
    );
    await orca.host.call('editor.open', { workspaceId: ws.id, path });
    return { opened: true, message: '' };
  }

  const ai = createAi({
    orca,
    log,
    changed,
    dataDir: DATA,
    pluginRoot: ROOT,
    service: builderService,
    projectById,
    openFile,
    openSession,
    servers: async (projectId) => {
      const p = await projectById(projectId);
      return (await connections.list(projectId, p.path)).map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        usable: isReady(c),
      }));
    },
  });
  // Decide before any await: Orca gives hooks 2 s.
  orca.hooks.on('agent.launch.before', (e, next) => {
    const out = ai.onLaunch(e);
    return out ? next(out) : undefined;
  });
  /** A project's Connections on their own, in the editor area (a project with no dashboards has nowhere else). */
  orca.panels.handle('conn.open', async ({ projectId }) => {
    const p = await projectById(projectId);
    const { workspaces } = await orca.host.call('workspace.list');
    const ws =
      workspaces.find((w) => w.projectId === projectId && w.path === p.path) ??
      workspaces.find((w) => w.projectId === projectId);
    if (!ws) return { opened: false, message: 'Open the project in Orca first.' };
    const path = '.strukt/local/dashboards/connections.strukt-dashboard';
    mkdirSync(join(ws.path, '.strukt', 'local', 'dashboards'), { recursive: true });
    writeFileSync(
      join(ws.path, path),
      `${JSON.stringify({ projectId, workspaceId: ws.id, connections: true, projectName: p.name, note: 'Opens this project’s connections in Orca.' }, null, 2)}\n`,
    );
    await orca.host.call('editor.open', { workspaceId: ws.id, path });
    return { opened: true, message: '' };
  });
  orca.panels.handle('ai.start', async (input) => ai.start(input));
  orca.panels.handle('ai.focus', async ({ sessionId }) => ai.focus(sessionId));
  orca.events.on('agent.status.changed', (p) => ai.onAgentStatus(p));
  orca.panels.handle('ai.get', async ({ sessionId }) => ({ session: ai.get(sessionId) }));
  orca.panels.handle('ai.list', async () => ({ sessions: ai.list() }));
  orca.panels.handle('ai.open', async ({ sessionId }) => {
    const v = ai.get(sessionId);
    if (!v) return { opened: false, message: 'That build is over.' };
    return openSession(v.projectId, sessionId);
  });
  orca.panels.handle('ai.decide', async ({ sessionId, decision, note }) => {
    await ai.decide(sessionId, decision, note);
    return { ok: true as const };
  });
  orca.panels.handle('ai.edit', async ({ sessionId, remove, add }) => ai.edit(sessionId, remove, add));

  // ------------------------------------------------------------------ schedule
  const timer = setInterval(() => {
    void (async () => {
      const ps = await projects().catch(() => []);
      for (const [k, a] of active) {
        if (Date.now() - a.seenAt > 30 * 60_000) {
          active.delete(k);
          continue;
        }
        const p = ps.find((x) => x.id === a.projectId);
        if (p) await refreshDashboard(p.id, p.path, a.spec, false);
      }
    })();
  }, TICK_MS);

  stoppers.add(async () => {
    clearInterval(timer);
    await ai.stop();
    await connections.closeAll();
  });
  log(`Strukt Dashboards started. Data in ${DATA}`);
}

/** A connection form's answers as a `.strukt/mcp.json` entry, with secret values kept apart. */
function entryOf(input: ConnectionInput): { entry: ProjectMcpServer; values: Record<string, string> } {
  const values: Record<string, string> = {};
  const named = (list: { name: string; value: string; secret: boolean }[]) =>
    Object.fromEntries(
      list
        .filter((x) => x.name.trim())
        .map((x) => {
          if (x.secret) values[x.name.trim()] = x.value;
          return [x.name.trim(), x.secret ? { secret: true as const } : x.value];
        }),
    );
  if (input.kind === 'command')
    return {
      entry: {
        title: input.title,
        command: input.command.trim(),
        ...(input.args.length ? { args: input.args } : {}),
        ...(input.env.length ? { env: named(input.env) } : {}),
      } as ProjectMcpServer,
      values,
    };
  if (input.kind === 'url')
    return {
      entry: {
        title: input.title,
        url: input.url.trim(),
        transport: input.transport,
        ...(input.oauth ? { auth: 'oauth' as const } : {}),
        ...(input.headers.length ? { headers: named(input.headers) } : {}),
      } as ProjectMcpServer,
      values,
    };
  const slotName =
    input.auth.type === 'bearer'
      ? 'Authorization'
      : input.auth.type === 'header' || input.auth.type === 'query'
        ? input.auth.name
        : input.auth.type === 'basic'
          ? 'password'
          : null;
  if (slotName && input.authValue.trim()) values[slotName] = input.authValue;
  const query = Object.fromEntries(
    input.query.filter((q) => q.name.trim()).map((q) => [q.name.trim(), q.value]),
  );
  return {
    entry: {
      title: input.title,
      api: {
        url: input.url.trim(),
        ...(input.method !== 'GET' ? { method: input.method } : {}),
        ...(input.auth.type !== 'none' ? { auth: input.auth } : {}),
        ...(Object.keys(query).length ? { query } : {}),
        ...(input.items.trim()
          ? { pagination: { style: 'next-link' as const, items: input.items.trim() } }
          : {}),
      },
    } as ProjectMcpServer,
    values,
  };
}

/** One per activation. Orca activates once, tests may mount the worker more than once. */
const stoppers = new Set<() => Promise<void>>();
/** Orca awaits this before it stops the worker: the timer goes and every connection closes. */
export async function deactivate(): Promise<void> {
  const all = [...stoppers];
  stoppers.clear();
  await Promise.all(all.map((stop) => stop()));
}
