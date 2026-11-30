/**
 * The checks before a dashboard is published: the spec parses as Strukt's spec v1 (which also
 * refuses secrets in arguments), and the page can run it: every server has a connector, every
 * tool is a read, `{{env.*}}` templates have values, and nothing reads a resource (connectors
 * give a page tools only). Problems are in the words the Mac app uses for the same spec.
 */
import { createHash } from 'node:crypto';
import {
  DashboardSpecSchema,
  isSecretName,
  issueLines,
  looksLikeSecret,
  type DashboardSpec,
} from '@strukt/shared/dashboards/index';
import { missingFromRepo } from './repo';
import type { LocalState } from './state';

/** What a session knows about a tool: its read-only and destructive marks. */
export interface ToolMarks {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

export interface CheckInput {
  /** The spec file's JSON. */
  json: unknown;
  state: LocalState;
  /** Tool marks by `server/tool`, when the agent has them from the session. */
  tools?: Record<string, ToolMarks>;
  /** The servers the repo's `.strukt/mcp.json` names, when it was read. */
  repoServers?: Record<string, unknown>;
}

export interface CheckResult {
  ok: boolean;
  spec: DashboardSpec | null;
  problems: string[];
  /** Spec servers with no connector yet: ask the developer, then `local-state.mjs connector`. */
  unmapped: string[];
  /** Tools with no read-only mark the developer hasn't confirmed are reads. */
  unconfirmed: string[];
  /** Env names the spec uses with no values yet. */
  missingEnv: string[];
  /**
   * Spec servers `.strukt/mcp.json` doesn't name. The page works without them, but Strukt for
   * Mac and Strukt for Orca can't read those sources until they are added (`repo-config.mjs`).
   */
  notInRepo: string[];
  /** The connector and exact tools each page call reads. */
  calls: { connector: string; tools: string[] }[];
  needs: { model: boolean; keep: boolean };
  specHash: string | null;
}

const ENV_REF = /\{\{\s*env\.([A-Za-z0-9_-]{1,48})\.(?:url|name|branch)\s*\}\}/g;

/** Every env name the spec's arguments use. */
export function envNamesOf(spec: DashboardSpec): string[] {
  const names = new Set<string>();
  for (const s of Object.values(spec.sources))
    for (const m of JSON.stringify(s.args ?? {}).matchAll(ENV_REF)) names.add(m[1]!.toLowerCase());
  return [...names].sort();
}

/** A stable hash of the parsed spec, for telling whether a published page is out of date. */
export const specHashOf = (spec: DashboardSpec) =>
  createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 16);

/** Values in the local state that look like secrets never go into a page. */
function stateSecrets(state: LocalState): string[] {
  const out: string[] = [];
  for (const [name, e] of Object.entries(state.env))
    for (const [k, v] of Object.entries(e))
      if (
        typeof v === 'string' &&
        (isSecretName(k) || [v, ...v.split(/[\s?&=/:#,;]+/)].some(looksLikeSecret))
      )
        out.push(`env.${name}.${k}`);
  return out;
}

export function checkSpec({ json, state, tools = {}, repoServers = {} }: CheckInput): CheckResult {
  const fail = (problems: string[]): CheckResult => ({
    ok: false,
    spec: null,
    problems,
    unmapped: [],
    unconfirmed: [],
    missingEnv: [],
    notInRepo: [],
    calls: [],
    needs: { model: false, keep: false },
    specHash: null,
  });
  const parsed = DashboardSpecSchema.safeParse(json);
  if (!parsed.success) return fail(issueLines(parsed.error));
  const spec = parsed.data as DashboardSpec;
  const problems: string[] = [];
  const unmapped = new Set<string>();
  const unconfirmed: string[] = [];
  const byConnector = new Map<string, Set<string>>();
  for (const [id, s] of Object.entries(spec.sources)) {
    if (s.resource !== undefined) {
      problems.push(
        `sources.${id}: a published page reads tools only. Read ${s.resource} through a tool of ${s.server}.`,
      );
      continue;
    }
    if (s.project !== undefined)
      problems.push(
        `sources.${id}: a published page reads its own connectors, not another project’s servers.`,
      );
    const connector = state.connectors[s.server];
    if (!connector) unmapped.add(s.server);
    const key = `${s.server}/${s.tool}`;
    const marks = tools[key];
    if (marks?.destructiveHint === true)
      problems.push(`sources.${id}: ${s.tool} is marked as changing data, so a dashboard never calls it.`);
    else if (marks?.readOnlyHint === false)
      problems.push(
        `sources.${id}: ${s.tool} is marked as not read-only, so a published page never calls it.`,
      );
    else if (marks?.readOnlyHint !== true && !state.confirmedReads.includes(key)) unconfirmed.push(key);
    if (connector) {
      const set = byConnector.get(connector) ?? new Set<string>();
      set.add(s.tool!);
      byConnector.set(connector, set);
    }
  }
  const missingEnv = envNamesOf(spec).filter((n) => !state.env[n]);
  for (const n of missingEnv) problems.push(`The spec uses {{env.${n}.…}}, and no value for ${n} is set.`);
  for (const path of stateSecrets(state))
    problems.push(`${path} in the local state looks like a secret. A page never holds one.`);
  for (const server of unmapped)
    problems.push(`${server} has no connector yet. Choose which connector reads it.`);
  for (const key of unconfirmed)
    problems.push(
      `${key.split('/')[1]} on ${key.split('/')[0]} has no read-only mark. Confirm it only reads before it is published.`,
    );
  return {
    ok: problems.length === 0,
    spec,
    problems,
    unmapped: [...unmapped],
    unconfirmed,
    missingEnv,
    notInRepo: missingFromRepo(spec, repoServers),
    calls: [...byConnector].map(([connector, set]) => ({ connector, tools: [...set].sort() })),
    needs: {
      model: Object.values(spec.sources).some((s) => s.read.from === 'model'),
      keep: Object.values(spec.sources).some((s) => s.keep !== undefined),
    },
    specHash: specHashOf(spec),
  };
}

/**
 * The capabilities a page declares: `mcp` with each connector and exactly the tools its sources
 * call, `desktop` for Install as app, and `sample`, `db` and `user` only when a source needs them.
 */
export function capabilitiesOf(result: Pick<CheckResult, 'calls' | 'needs'>): Record<string, unknown> {
  return {
    mcp: { servers: result.calls.map((c) => ({ server: c.connector, tools: c.tools })) },
    desktop: {},
    ...(result.needs.model ? { sample: {} } : {}),
    ...(result.needs.keep ? { db: {}, user: {} } : {}),
  };
}
