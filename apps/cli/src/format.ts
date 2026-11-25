/** Human output for command results: short lines, tables for lists, plain words. */
import {
  describeSecretStore,
  diagnosticsRunText,
  mcpPublisherLine,
  serverState,
  type McpOrigin,
  type DiagnosticsStatus,
  type McpStateInput,
  type SecretStoreInfo,
} from '@strukt/shared';

const PREFERRED_COLUMNS = [
  'id',
  'seq',
  'title',
  'name',
  'type',
  'kind',
  'status',
  'projectId',
  'repoPath',
  'branch',
  'ref',
  'snippet',
  'folder',
  'added',
  'text',
  'reason',
  'message',
];

function scalar(value: unknown): boolean {
  return value === null || value === undefined || ['string', 'number', 'boolean'].includes(typeof value);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keys that name a thing, in the order a short summary uses them. */
const LABEL_KEYS = ['name', 'displayName', 'title', 'label', 'id'];

/** A record's own name, when it has one. */
function labelOf(value: Record<string, unknown>): string | null {
  for (const k of LABEL_KEYS) if (typeof value[k] === 'string' && value[k]) return value[k];
  return null;
}

/** A string that holds a JSON object or array (a settings file's text) as that value. */
function fromJsonText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!/^(\{[\s\S]*\}|\[[\s\S]*\])$/.test(text)) return value;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return value;
  }
}

/**
 * A value on one line, in words: never JSON. Lists of plain values are joined, lists of
 * records name them (or count them), records read as `key: value` pairs.
 */
function inline(raw: unknown, depth = 0): string {
  const value = fromJsonText(raw);
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return 'none';
    if (value.every(scalar)) return value.map((v) => inline(v)).join(', ');
    const labels = value.map((v) => (isRecord(v) ? labelOf(v) : null));
    if (labels.every((l) => l !== null)) return labels.join(', ');
    return `${value.length} item${value.length === 1 ? '' : 's'}`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return 'none';
    if (depth > 0) return labelOf(value) ?? `${entries.length} field${entries.length === 1 ? '' : 's'}`;
    return entries.map(([k, v]) => `${k}: ${inline(v, depth + 1)}`).join(', ');
  }
  return String(value);
}

function cell(value: unknown): string {
  return inline(value);
}

const indent = (text: string, by = '  ') =>
  text
    .split('\n')
    .map((l) => (l ? `${by}${l}` : l))
    .join('\n');

export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/**
 * Rows as a table: up to five plain columns, preferred ones first. The last column is never
 * cut. Rows with no plain fields at all read as blocks of key and value lines instead.
 */
export function table(rows: readonly unknown[], columnsWanted?: readonly string[]): string {
  if (rows.length === 0) return 'Nothing to show.';
  if (!rows.every(isRecord)) return rows.map((r) => (isRecord(r) ? inline(r) : `- ${inline(r)}`)).join('\n');
  const keys: string[] = [];
  for (const r of rows)
    for (const [k, v] of Object.entries(r))
      if (!keys.includes(k) && scalar(v) && v !== undefined && v !== null) keys.push(k);
  let columns = columnsWanted
    ? [...columnsWanted]
    : PREFERRED_COLUMNS.filter((c) => keys.includes(c)).slice(0, 5);
  if (columns.length === 0) columns = keys.slice(0, 5);
  // A table with nothing that names each row (an owner's login) leads with the row's first field.
  const naming = ['id', 'seq', 'title', 'name', 'ref'];
  if (!columnsWanted && columns.length && !columns.some((c) => naming.includes(c))) {
    const first = keys.find((k) => !columns.includes(k));
    if (first) columns = [first, ...columns].slice(0, 5);
  }
  if (columns.length === 0) return rows.map((r) => keyValues(r)).join('\n\n');
  const widths = columns.map((c) => Math.min(48, Math.max(c.length, ...rows.map((r) => cell(r[c]).length))));
  const line = (values: string[]) =>
    values
      .map((v, i) =>
        i === values.length - 1
          ? v
          : v.length > widths[i]!
            ? `${v.slice(0, widths[i]! - 1)}…`
            : v.padEnd(widths[i]!),
      )
      .join('  ')
      .trimEnd();
  return [
    line(columns.map((c) => c.toUpperCase())),
    ...rows.map((r) => line(columns.map((c) => cell(r[c])))),
  ].join('\n');
}

/**
 * A record as key and value lines. A nested record or a list of records goes under its key,
 * indented; plain lists are joined on the line.
 */
export function keyValues(value: Record<string, unknown>): string {
  const keys = Object.keys(value).filter((k) => value[k] !== undefined);
  if (keys.length === 0) return 'Nothing to show.';
  const width = Math.max(...keys.map((k) => k.length));
  return keys
    .map((k) => {
      const v = fromJsonText(value[k]);
      if (isRecord(v) && Object.keys(v).length) return `${k}\n${indent(keyValues(v))}`;
      if (Array.isArray(v) && v.length && !v.every(scalar)) return `${k}\n${indent(table(v))}`;
      return `${k.padEnd(width)}  ${cell(v)}`.trimEnd();
    })
    .join('\n');
}

const kb = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
const clock = (at: number) => new Date(at).toTimeString().slice(0, 5);

/** `strukt diagnostics status` (and start and stop, which answer with it). */
export function diagnosticsText(d: DiagnosticsStatus): string {
  const lines = [
    d.recording
      ? `Recording since ${clock(d.since ?? Date.now())}, a sample every ${Math.round(d.intervalMs / 1000)} s` +
        `${d.paused ? `, waiting while ${d.paused}` : ''}. ${d.samples} sample${d.samples === 1 ? '' : 's'} so far.`
      : 'Not recording. Start with: strukt diagnostics start',
    `On disk: ${kb(d.size.bytes)} in ${d.folder}/samples (at most ${kb(d.caps.maxBytes)}, ${d.caps.keepDays} days).`,
  ];
  if (d.recording && d.samples)
    lines.push(
      `Cost: ${d.overhead.sampleMs} ms and ${d.overhead.cpuMs} ms of CPU a sample, ${d.overhead.cpuShare}% of one core.`,
    );
  lines.push(
    d.findings.updatedAt
      ? `Findings: ${d.findings.file}, updated ${new Date(d.findings.updatedAt).toLocaleString('en-GB')}.`
      : `Findings: none yet. The Claude session writes ${d.findings.file}.`,
    '',
    diagnosticsRunText(d.run),
  );
  return lines.join('\n');
}

interface InboxRow {
  id: string;
  kind: string;
  title: string;
  options?: { label: string }[];
  recommended?: number | null;
}

/** The cards, then each card's options under it with the number --choice takes. */
function inboxText(cards: InboxRow[]): string {
  if (cards.length === 0) return 'Nothing to show.';
  const rows = table(cards, ['id', 'kind', 'title', 'blocking', 'state']).split('\n');
  const out = [rows[0]!];
  cards.forEach((c, i) => {
    out.push(rows[i + 1]!);
    (c.options ?? []).forEach((o, n) =>
      out.push(`    ${n}  ${o.label}${c.recommended === n ? ' (recommended)' : ''}`),
    );
  });
  if (cards.some((c) => c.options?.length))
    out.push('', 'Pick one with: strukt inbox answer --card-id <id> --choice <number>');
  return out.join('\n');
}

/** Hand-written output for procedures where a generic dump reads poorly. */
const SPECIAL: Record<string, (result: never) => string> = {
  'inbox.list': inboxText,
  // Who called Strukt's MCP server lately: names, counts and the last call's time.
  'outside.callers': (
    r: { agent: string | null; calls: number; asked: number; lastAt: number; lastTool: string }[],
  ) =>
    r.length
      ? table(
          r.map((c) => ({
            agent: c.agent ?? 'No name given',
            calls: c.calls,
            asked: c.asked,
            last: `${c.lastTool}, ${new Date(c.lastAt).toLocaleString('en-GB')}`,
          })),
        )
      : 'No outside agent has called yet.',
  'diagnostics.status': diagnosticsText,
  'diagnostics.start': diagnosticsText,
  'diagnostics.stop': diagnosticsText,
  // A summary reads best as its Markdown; --json has the data.
  'diagnostics.summary': (r: { markdown: string }) => r.markdown.trimEnd(),
  'diagnostics.export': (r: { markdown: string; samples?: unknown[] }) =>
    [
      r.markdown.trimEnd(),
      '',
      r.samples
        ? `The export also has ${r.samples.length} raw samples. Save it all with: strukt diagnostics export --since <time> --json > strukt-diagnostics.json`
        : 'Summary only.',
    ].join('\n'),
  'diagnostics.report': () => 'Noted.',
  health: (h: {
    pid: number;
    version: string;
    uptimeMs: number;
    connections: number;
    activeWork: boolean;
    dataDir?: string | null;
    secrets?: SecretStoreInfo | null;
  }) =>
    [
      `The daemon is running: pid ${h.pid}, version ${h.version}, up ${formatDuration(h.uptimeMs)}, ` +
        `${h.connections} live connection${h.connections === 1 ? '' : 's'}, ` +
        (h.activeWork ? 'work in progress.' : 'nothing in progress.'),
      ...(h.dataDir ? [`Data folder: ${h.dataDir}`] : []),
      ...(h.secrets ? [`Secrets: ${describeSecretStore(h.secrets)}`] : []),
    ].join('\n'),
  // strukt doctor: one line per check, with what to do about anything missing.
  'setup.requirements': (
    list: {
      label: string;
      state: 'ok' | 'warn' | 'missing';
      detail: string;
      fix?: string;
      required?: boolean;
    }[],
  ) =>
    [
      ...list.map(
        (r) =>
          `${{ ok: '✓', warn: '!', missing: '✗' }[r.state]} ${r.label}: ${r.detail}${r.fix ? ` ${r.fix}` : ''}`,
      ),
      list.some((r) => r.required && r.state !== 'ok')
        ? 'Strukt needs the marked lines fixed before it can make spaces.'
        : list.some((r) => r.state !== 'ok')
          ? 'Everything Strukt needs is here. Marked lines are optional.'
          : 'Everything Strukt needs is here.',
    ].join('\n'),
  'mcp.list': (list: McpRow[]) => mcpTable(list),
  // Before you connect: who publishes it first, in the app's words, then what it would run.
  'mcp.preview': ({ publisher, ...rest }: { publisher?: string | null } & Record<string, unknown>) =>
    [publisher, keyValues(rest)].filter(Boolean).join('\n'),
  'mcp.search': (r: {
    servers: {
      name: string;
      title: string;
      repository: string | null;
      installs: { label: string; command: string }[];
      origin: McpOrigin | null;
    }[];
    nextCursor: string | null;
  }) =>
    [
      ...(r.servers.length ? [] : ['No servers found.']),
      ...r.servers.map(
        (s) =>
          `${s.name}  ${s.title}\n` +
          indent(
            [
              mcpPublisherLine(s.origin, s.repository),
              ...s.installs.map((i) => `${i.label}: ${i.command}`),
            ].join('\n'),
          ),
      ),
      ...(r.nextCursor ? [`More results: add --cursor ${r.nextCursor}`] : []),
    ].join('\n'),
  // Text generators (D24): what small calls use now, then one row per generator.
  'generators.list': (r: {
    smallCalls: string;
    inUse: string | null;
    generators: {
      id: string;
      displayName: string;
      on: boolean;
      baseUrl: string;
      defaultBaseUrl: string;
      model: string;
      needsKey: boolean;
      local: boolean;
      hasKey: boolean;
      price: { input: number; output: number } | null;
    }[];
  }) =>
    [
      `Small calls use: ${r.smallCalls ? `${r.smallCalls} (chosen)` : 'the default agent'}, now ${r.inUse ?? 'nothing'}.`,
      table(
        r.generators.map((g) => ({
          id: g.id,
          name: g.displayName,
          state: g.on ? 'on' : 'off',
          address: g.baseUrl || g.defaultBaseUrl || 'not set',
          model: g.model || 'not chosen',
          key: g.hasKey ? 'saved' : g.local || !g.needsKey ? 'not needed' : 'missing',
          price: g.local
            ? 'free on this Mac'
            : g.price
              ? `$${g.price.input} / $${g.price.output} per MTok, estimated`
              : g.model
                ? 'Unknown price'
                : '',
        })),
        ['id', 'name', 'state', 'address', 'model', 'key', 'price'],
      ),
    ].join('\n'),
  'mcp.forProject': (r: {
    servers: (McpRow & { from: string })[];
    pending: {
      key: string;
      displayName: string;
      reason: 'new' | 'changed';
      secrets: string[];
      hash: string;
      oauth?: boolean;
      preview?: { command?: string };
    }[];
    problems: { key: string; reason: string }[];
    fileError: string | null;
  }) =>
    [
      r.servers.length
        ? table(
            r.servers.map((s) => ({
              id: s.id,
              name: s.displayName,
              from: s.from,
              ...mcpStateRow(s),
            })),
            ['id', 'name', 'from', 'state', 'reason'],
          )
        : 'This project has no MCP servers yet.',
      // What confirm-from-repo needs: the key, the exact command and the hash of what you saw.
      ...r.pending.map(
        (p) =>
          `Waiting for you: ${p.displayName}, ${p.reason === 'new' ? 'new in the repo' : 'changed in the repo'}\n` +
          indent(
            keyValues({
              key: p.key,
              runs: p.preview?.command,
              needs: p.secrets.length ? p.secrets : undefined,
              signsIn: p.oauth ? 'through the browser' : undefined,
              hash: p.hash,
            }),
          ),
      ),
      ...r.problems.map((p) => `Problem in .strukt/mcp.json, ${p.key}: ${p.reason}`),
      ...(r.fileError ? [`.strukt/mcp.json can't be read: ${r.fileError}`] : []),
    ].join('\n'),
  // A space's chat: one line per entry, then where the session is.
  'ai.timeline': (
    t: { entries: { seq: number; kind: string; text: string }[] } & Record<string, unknown>,
  ) => {
    const { entries, ...rest } = t;
    const first = (text: string) => {
      const line = text.split('\n').find((l) => l.trim()) ?? '';
      return line.length > 120 ? `${line.slice(0, 119)}…` : line;
    };
    return [
      entries.length
        ? entries.map((e) => `#${e.seq}  ${e.kind}  ${first(e.text)}`.trimEnd()).join('\n')
        : 'No messages yet.',
      keyValues(rest),
    ].join('\n\n');
  },
  // The export is a file: text mode says what is in it and how to save it.
  'settings.export': (b: {
    app: Record<string, unknown>;
    projects: unknown[];
    workflows: unknown[];
    mcp: unknown[];
    dashboards: unknown[];
  }) => {
    const n = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
    return [
      `Your settings export has ${n(Object.keys(b.app).length, 'app setting')}, ${n(b.projects.length, 'project')}, ` +
        `${n(b.workflows.length, 'workflow')}, ${n(b.mcp.length, 'MCP server')}, ${n(b.dashboards.length, 'dashboard')} and your editor settings.`,
      'Save it with: strukt settings export --json > strukt-settings.json',
    ].join('\n');
  },
  'daemon.stop': () => 'The daemon is stopping. Queued work waits until it starts again.',
  'presence.active': () => 'Noted: housekeeping runs at full speed.',
  'projects.inspect': (r: {
    name: string;
    root: string;
    defaultBranch: string;
    remoteUrl: string | null;
    added: string[];
    detection: {
      monorepo: boolean;
      packageManager: string;
      projects: { name: string; appPath: string }[];
      leftOut?: { name: string; appPath: string; reason: string }[];
    };
  }) =>
    [
      `${r.name} (${r.root}): ${r.detection.monorepo ? 'monorepo' : 'single repo'}, ${r.detection.packageManager}, ` +
        `default branch ${r.defaultBranch}${r.remoteUrl ? `, remote ${r.remoteUrl}` : ''}.`,
      table(
        r.detection.projects.map((p) => ({
          name: p.name,
          folder: p.appPath === '.' ? 'whole repo' : p.appPath,
          added: r.added.includes(p.appPath) ? 'yes' : 'no',
        })),
      ),
      ...(r.detection.leftOut?.length
        ? [
            'Left out:',
            ...r.detection.leftOut.map(
              (p) => `  ${p.appPath}: ${p.reason}${r.added.includes(p.appPath) ? ' Added already.' : ''}`,
            ),
            `Add one anyway with: strukt projects add --repo-path ${r.root} --projects '[{"appPath":"${r.detection.leftOut[0]!.appPath}","name":"${r.detection.leftOut[0]!.name}"}]'`,
          ]
        : []),
    ].join('\n'),
  'projects.add': (list: { name: string; appPath: string }[]) =>
    `Added ${list.length} project${list.length === 1 ? '' : 's'}: ${list
      .map((p) => (p.appPath === '.' ? `${p.name} (whole repo)` : p.name))
      .join(', ')}.`,
  'queue.addBrief': (q: { id: string; title: string; status: string }) =>
    `Added "${q.title}" to ${q.status === 'todo' ? 'Todo' : 'the queue'} (${q.id}).`,
};

type McpRow = McpStateInput & { scope: string; tools: readonly string[]; needsMapping?: boolean };

/**
 * An MCP server's state and the reason for it, in the same words as every screen
 * (`serverState`): `strukt mcp list` and `strukt mcp project` show them (WP7).
 */
export function mcpStateRow(s: McpRow): { state: string; reason: string } {
  const st = serverState(s);
  if (st.reason) return { state: st.label, reason: st.reason };
  const tools = `${s.tools.length} tool${s.tools.length === 1 ? '' : 's'}`;
  return {
    state: st.label,
    reason: s.needsMapping ? `${tools}. Map its tools so Work can show its items.` : `${tools}.`,
  };
}

/** One line per server: its id, name, where it comes from, its state and why. */
function mcpTable(list: McpRow[]): string {
  if (list.length === 0) return 'No MCP servers yet. Add one with strukt mcp add.';
  return table(
    list.map((s) => ({ id: s.id, name: s.displayName, scope: s.scope, ...mcpStateRow(s) })),
    ['id', 'name', 'scope', 'state', 'reason'],
  );
}

export function formatResult(path: string, result: unknown): string {
  const special = SPECIAL[path];
  if (special) return special(result as never);
  if (Array.isArray(result)) return table(result);
  if (isRecord(result)) return keyValues(result);
  if (result === null) return 'Nothing to show.';
  return cell(result);
}

export function formatEvent(event: {
  seq: number;
  at: number;
  type: string;
  subjectType: string | null;
  subjectId: string | null;
  data: unknown;
}): string {
  const time = new Date(event.at).toISOString().slice(11, 19);
  const subject = event.subjectId ? ` ${event.subjectType ?? ''}:${event.subjectId}` : '';
  const data =
    isRecord(event.data) && Object.keys(event.data).length
      ? ` ${Object.entries(event.data)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => `${k}=${inline(v, 1)}`)
          .join(' ')}`
      : '';
  return `${time}  #${event.seq}  ${event.type}${subject}${data}`;
}
