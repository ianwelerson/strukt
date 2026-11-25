/**
 * The account probe: what Claude Code says about the sign-in, without a turn and without tokens.
 *
 * It starts Claude Code with nothing to do: no settings files, no hooks, no tools, no MCP
 * servers and no saved session, the same pins as a session, and in a process group that goes
 * with the daemon. Claude Code answers the SDK's initialize with the account (where its
 * sign-in comes from, the plan) and the models it offers, and its usage call with the plan's
 * 5-hour and weekly windows when the plan has them. Then it is closed. No prompt is ever sent.
 */
import type {
  Options,
  SDKControlGetUsageResponse,
  SDKControlInitializeResponse,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { AccountWindow, AgentAccount } from '@strukt/providers';
import { tmpdir } from 'node:os';
import { firstPartyModelId } from './models';
import { pinnedSettings } from './pin';

/** How long a probe may take before it counts as unreadable. */
export const PROBE_TIMEOUT_MS = 20_000;

/** The usage windows Strukt shows, by the name Claude Code gives them. */
const WINDOWS: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'weekly limit',
  seven_day_opus: 'weekly Opus limit',
  seven_day_sonnet: 'weekly Sonnet limit',
};

/** The SDK options for a probe: nothing loaded, nothing allowed, nothing kept. */
export function probeOptions(env: Record<string, string | undefined>, executable?: string): Options {
  return {
    cwd: tmpdir(),
    env,
    persistSession: false,
    settingSources: [],
    settings: { ...pinnedSettings(env), disableAllHooks: true },
    tools: [],
    allowedTools: [],
    strictMcpConfig: true,
    mcpServers: {},
    ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
  };
}

/** A prompt stream that never sends anything: the probe has no turn. Ends when `stop` settles. */
function nothing(stop: Promise<void>): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        await stop;
        return { done: true, value: undefined };
      },
    }),
  };
}

/** Strukt's model ids among what Claude Code offers (`resolvedModel`, else the value). */
function modelIds(init: SDKControlInitializeResponse): string[] {
  const ids = new Set<string>();
  for (const m of init.models ?? []) {
    const id = m.resolvedModel ?? m.value;
    if (/^claude-/.test(id)) ids.add(firstPartyModelId(id));
  }
  return [...ids];
}

/** The plan's windows from the usage answer. Utilization comes as a percentage. */
export function windowsOf(usage: SDKControlGetUsageResponse | null): AccountWindow[] {
  if (!usage?.rate_limits_available || !usage.rate_limits) return [];
  const limits = usage.rate_limits;
  const out: AccountWindow[] = [];
  const add = (
    key: string,
    limit: string,
    w: { utilization: number | null; resets_at: string | null } | null | undefined,
  ) => {
    // A window the plan doesn't have comes as null or without a figure.
    if (!w || w.utilization === null || w.utilization === undefined) return;
    if (out.some((o) => o.limit.toLowerCase() === limit.toLowerCase())) return;
    const resetsAt = w.resets_at ? Date.parse(w.resets_at) : NaN;
    out.push({
      key,
      limit,
      used: Math.max(0, Math.min(1, w.utilization / 100)),
      ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
    });
  };
  for (const [key, limit] of Object.entries(WINDOWS))
    add(key, limit, (limits as Record<string, Parameters<typeof add>[2]>)[key]);
  // Limits for one model family, named by Claude Code ("Opus"), unless shown above already.
  for (const m of limits.model_scoped ?? []) {
    const name = m.display_name?.trim();
    if (!name || out.some((o) => o.limit.toLowerCase().includes(name.toLowerCase()))) continue;
    add(`model:${name}`, `${name} limit`, m);
  }
  return out;
}

/** The account from the initialize answer and the usage answer. Keeps no email or organization. */
export function accountOf(
  init: SDKControlInitializeResponse,
  usage: SDKControlGetUsageResponse | null,
): AgentAccount {
  const a = init.account ?? {};
  const token = a.tokenSource && a.tokenSource !== 'none' ? a.tokenSource : null;
  const key = a.apiKeySource && a.apiKeySource !== 'none' ? a.apiKeySource : null;
  // Bedrock, Vertex and the rest sign in outside Claude Code, with the cloud account.
  const cloud = a.apiProvider && a.apiProvider !== 'firstParty' ? a.apiProvider : null;
  return {
    signedIn: Boolean(token ?? key ?? cloud),
    source: token ?? key ?? cloud,
    plan: usage?.subscription_type ?? a.subscriptionType ?? null,
    ...(a.apiProvider ? { backend: a.apiProvider } : {}),
    models: modelIds(init),
    windows: windowsOf(usage),
  };
}

type Query = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
  initializationResult(): Promise<SDKControlInitializeResponse>;
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(opts?: {
    skipBehaviors?: boolean;
  }): Promise<SDKControlGetUsageResponse>;
  close(): void;
};

/** Runs one probe. Null when Claude Code doesn't answer in time or fails to start. */
export async function probeAccount(
  query: Query,
  options: Options,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<AgentAccount | null> {
  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), timeoutMs)));
  let q: ReturnType<Query> | undefined;
  const read = (async () => {
    q = query({ prompt: nothing(stopped), options });
    const init = await q.initializationResult();
    let usage: SDKControlGetUsageResponse | null = null;
    try {
      usage = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
    } catch {
      // An experimental call: without it the account still reads, with no windows.
    }
    return accountOf(init, usage);
  })().catch(() => null);
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
    stop();
    q?.close();
  }
}
