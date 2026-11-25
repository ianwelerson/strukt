/**
 * Code mode for an agent session (ADR 0061): one host tool, `run_code`, in place of every MCP
 * tool. The agent writes a short async function body that calls tools as typed functions
 * (`await linear.list_issues({ team: 'core' })`), filters and combines what they give back, and
 * returns only what it needs. Each call inside still goes through the session's requirement: a tool
 * that asks first shows its card and the code waits for your answer.
 */
import type { CallPurpose, CallRecorder, HostTool, HostToolResult, ToolPermit } from '@strukt/providers';
import { trackCall } from '@strukt/providers';
import { newId, redactText, type Logger } from '@strukt/shared';
import { z } from 'zod';
import type { McpHost } from '../host';
import { buildCatalog, overview, type CatalogInput, type CodeCatalog } from './catalog';
import { CodeCallRefused, runCode, type CodeRunLimits, type CodeRunResult, type SpawnRunner } from './run';
import type { CodeRunStats } from './stats';

export const CODE_TOOL = 'run_code';

export const RunCodeArgs = z
  .object({
    code: z
      .string()
      .min(1)
      .max(50_000)
      .describe(
        'The body of an async JavaScript function. Call tools with await, e.g. `const issues = await linear.list_issues({ team: "core" })`, and return what you need.',
      ),
  })
  .strict();

type HostPart = Pick<McpHost, 'agentServers' | 'tools' | 'get' | 'call'>;

export interface CodeModeOptions {
  host: HostPart;
  /** The project whose servers the session reaches; none: the app-wide ones. */
  projectId?: string;
  /** The session's requirement. Without one, only tools the server marks as reading run. */
  requirement?: ToolPermit;
  calls?: CallRecorder;
  purpose?: CallPurpose;
  spaceId?: string | null;
  stats?: CodeRunStats;
  log?: Pick<Logger, 'warn' | 'info'>;
  sandbox?: boolean;
  limits?: Partial<CodeRunLimits>;
  spawn?: SpawnRunner;
  /** The signal of the work a run is part of (Stop in a chat). */
  signal?: () => AbortSignal | undefined;
}

/** The servers a session reaches, with their tools as last listed. */
export function catalogFor(host: HostPart, projectId?: string): CodeCatalog {
  const inputs: CatalogInput[] = Object.keys(host.agentServers(projectId)).map((id) => {
    let name = id;
    try {
      name = host.get(id).displayName;
    } catch {
      // A server removed in between keeps its id as its name.
    }
    let tools: CatalogInput['tools'];
    try {
      tools = host.tools({ id });
    } catch {
      tools = [];
    }
    return { id, name, tools };
  });
  return buildCatalog(inputs);
}

/** What the agent is told about code mode, with each server and its tools' names. */
export function codeModeInstructions(catalog: CodeCatalog, server = 'strukt'): string {
  if (!catalog.servers.length) return '';
  return [
    `MCP tools in this session are reached through code: call mcp__${server}__${CODE_TOOL} with the body of an async JavaScript function. Each server is a namespace and each tool an async function that takes one object and gives back the tool's JSON (or its text):`,
    overview(catalog),
    "Before calling a tool you haven't used, read its input with `return await strukt.describe('server.tool')` (or a whole server's with `strukt.describe('server')`); `strukt.search('words')` finds tools. Make several calls in one run, filter and combine in code, and return only what you need: the run's result is all you see, with console.log lines. The code has no network, files, timers or require. Tools that change things ask the user first and the code waits for the answer; a refused call throws.",
  ].join('\n\n');
}

/** What a structured or text answer becomes in code: its JSON when it is JSON, else the text. */
function valueOf(result: { text: string; structured?: unknown }): unknown {
  if (result.structured !== undefined) return result.structured;
  const text = result.text.trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.parse(text);
    } catch {
      // Not JSON after all: the text.
    }
  }
  return result.text;
}

/** The answer the agent gets for a run. */
export function runText(r: CodeRunResult): HostToolResult {
  const parts: string[] = [];
  if (r.outcome === 'ok') {
    parts.push(r.value === undefined ? 'The code returned nothing.' : `Returned:\n${r.value}`);
    if (r.cut)
      parts.push(`(The result was longer and was cut. Return less: filter or pick fields in the code.)`);
  } else parts.push(r.error ?? 'The code failed.');
  if (r.logs.trim()) parts.push(`Console:\n${r.logs.trimEnd()}`);
  if (r.calls.length)
    parts.push(
      `Calls: ${r.calls
        .map((c) => `${c.path} ${c.ok ? 'ok' : c.refused ? 'refused' : 'failed'} ${Math.round(c.ms)} ms`)
        .join('; ')}`,
    );
  return { text: parts.join('\n\n'), ...(r.outcome === 'ok' ? {} : { isError: true }) };
}

/** The `run_code` host tool for one session. */
export function codeModeTool(options: CodeModeOptions): HostTool {
  return {
    name: CODE_TOOL,
    description:
      "Runs a short async JavaScript function body that calls this session's MCP tools as functions (server.tool(input)) in a sandbox with no network or files, and gives back what it returns. Tools that change things ask the user first.",
    input: RunCodeArgs,
    // The run itself only reads; each tool call inside goes through the requirement.
    readOnly: true,
    async run(args): Promise<HostToolResult> {
      const parsed = RunCodeArgs.safeParse(args);
      if (!parsed.success) return { text: 'Pass the code as `code`, a string.', isError: true };
      const runId = newId('cr');
      const catalog = catalogFor(options.host, options.projectId);
      let n = 0;
      const outer = options.signal?.();
      options.stats?.begin();
      const result = await runCode(parsed.data.code, {
        catalog,
        ...(outer ? { signal: outer } : {}),
        ...(options.limits ? { limits: options.limits } : {}),
        ...(options.sandbox !== undefined ? { sandbox: options.sandbox } : {}),
        ...(options.spawn ? { spawn: options.spawn } : {}),
        call: async (tool, input, ctx) => {
          const call = { tool: `mcp__${tool.server}__${tool.tool}`, input, id: `${runId}-${++n}` };
          const requirement = options.requirement;
          if (!requirement) {
            if (!tool.readOnly)
              throw new CodeCallRefused(
                `${tool.path} can change things, and this session can't ask the user. It didn't run.`,
              );
          } else {
            const verdict = requirement.check(call);
            if (verdict.decision === 'deny')
              throw new CodeCallRefused(`${tool.path} was refused: ${verdict.reason}`);
            if (verdict.decision === 'ask') {
              const answer = await ctx.waitFor(requirement.approve(call, verdict.reason, ctx.signal));
              if (!answer.allow)
                throw new CodeCallRefused(
                  answer.message ?? `The user didn't allow ${tool.path}. It didn't run.`,
                );
            }
          }
          // Still reaching this session now: turned off, removed or failing since stops it here.
          if (!(tool.server in options.host.agentServers(options.projectId)))
            throw new Error(`${tool.server} isn't connected for this session now.`);
          const out = await trackCall(
            options.calls,
            {
              kind: 'mcp',
              service: `mcp:${tool.server}`,
              name: tool.tool,
              ...(options.purpose ? { purpose: options.purpose } : {}),
              ...(options.spaceId ? { spaceId: options.spaceId } : {}),
              ...(options.projectId ? { projectId: options.projectId } : {}),
            },
            () => options.host.call(tool.server, tool.tool, input, { signal: ctx.signal }),
          );
          return valueOf(out);
        },
      });
      options.stats?.note(result, options.purpose ?? 'space');
      logRun(options.log, result, options.purpose);
      return runText(result);
    },
  };
}

/**
 * One line per run in the daemon log; a warning (which diagnostics keep) when the sandbox
 * didn't start, crashed or a run timed out. A run whose code threw is the agent's own mistake:
 * info only.
 */
function logRun(log: CodeModeOptions['log'], r: CodeRunResult, purpose?: CallPurpose): void {
  if (!log) return;
  const fields = {
    part: 'code',
    code: r.outcome,
    purpose: purpose ?? 'space',
    calls: r.calls.length,
    failedCalls: r.calls.filter((c) => !c.ok).length,
    ms: Math.round(r.ms),
    startMs: Math.round(r.startMs),
    waitMs: Math.round(r.waitMs),
  };
  if (r.outcome === 'sandbox_failed' || r.outcome === 'crashed' || r.outcome === 'timeout')
    log.warn({ ...fields, reason: redactText(r.error ?? '').slice(0, 160) }, 'code run failed');
  else log.info(fields, 'code run');
}
