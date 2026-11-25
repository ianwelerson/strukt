/**
 * Strukt as a local MCP server for agents outside it (D34.4, ADR 0068). Off by default
 * (`advanced.mcpServer`). `strukt mcp serve` speaks MCP over stdio and forwards each call here,
 * so the rules live in the daemon: a few procedures only, under Home's tiers. `read` runs at
 * once, `confirm` makes an approval card in Needs you and runs only when you allow it, and
 * nothing else is reachable.
 */
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import { listProcedures, routerCall } from './procedures';
import type { ApiContext } from './trpc';

/** What outside agents can reach: list, read and message spaces. */
export const OUTSIDE_PATHS = [
  'spaces.list',
  'spaces.timeline',
  'spaces.listening',
  'ai.timeline',
  'spaces.message',
] as const;

/** Most of what a tool answers is JSON; long answers are cut so an outside turn stays small. */
export const OUTSIDE_MAX_TEXT = 24_000;

/** The tool name an outside agent sees: `spaces.list` → `spaces_list`. */
export const outsideToolName = (path: string) => path.replace(/\./g, '_');

export interface OutsideTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: { type: 'object'; [k: string]: unknown };
  readOnly: boolean;
}

export const OutsideCallInput = z
  .object({
    tool: z.string().min(1).max(100),
    args: z.record(z.string(), z.unknown()).default({}),
    /** The outside agent's name as it introduced itself, for the card. */
    agent: z.string().trim().max(100).optional(),
  })
  .strict();

const OFF =
  "Strukt's MCP server is off. Turn on Settings › Advanced › Strukt as an MCP server, or `strukt settings set advanced.mcpServer true`.";

function on(ctx: ApiContext): void {
  if (!ctx.core.settings.get()['advanced.mcpServer']) throw new StruktError('CONFLICT', OFF);
}

function schemaOf(input: unknown): OutsideTool['inputSchema'] {
  if (input instanceof z.ZodType) {
    try {
      const schema = z.toJSONSchema(input, { io: 'input', unrepresentable: 'any' }) as Record<
        string,
        unknown
      >;
      delete schema.$schema;
      if (schema.type === 'object') return schema as OutsideTool['inputSchema'];
    } catch {
      // A schema JSON Schema can't express: the daemon checks the arguments itself.
    }
  }
  return { type: 'object', additionalProperties: true };
}

const procedures = () => {
  const all = new Map(listProcedures().map((p) => [p.path, p]));
  return OUTSIDE_PATHS.map((path) => all.get(path)!).filter(
    (p) => p && p.meta?.tier && p.meta.tier !== 'never' && p.kind !== 'subscription',
  );
};

/** The tools outside agents get, while the server is on. */
export function outsideTools(ctx: ApiContext): OutsideTool[] {
  on(ctx);
  return procedures().map((p) => {
    const tier = p.meta!.tier!;
    const title = p.meta!.title ?? p.path;
    return {
      name: outsideToolName(p.path),
      description:
        tier === 'confirm'
          ? `${title}. ${p.meta!.description ?? ''} Asks the user first in Strukt: nothing runs until they allow it.`
          : `${title}. ${p.meta!.description ?? ''}`,
      inputSchema: schemaOf(p.input),
      readOnly: tier === 'read',
    };
  });
}

const text = (value: unknown) => {
  const t = typeof value === 'string' ? value : (JSON.stringify(value, null, 1) ?? 'null');
  return t.length > OUTSIDE_MAX_TEXT ? `${t.slice(0, OUTSIDE_MAX_TEXT)}\n… (cut: ${t.length} characters)` : t;
};

/**
 * One outside call. A read answers at once. A confirm puts an approval card in Needs you and
 * answers that it asked; when you allow it, it runs as you would run it. Declined, nothing runs.
 */
export async function outsideCall(
  ctx: ApiContext,
  input: z.input<typeof OutsideCallInput>,
): Promise<{ text: string; asked?: { cardId: string } }> {
  on(ctx);
  const { tool, args, agent } = OutsideCallInput.parse(input);
  const procedure = procedures().find((p) => outsideToolName(p.path) === tool);
  if (!procedure) throw new StruktError('NOT_FOUND', `Strukt has no tool ${tool} for outside agents.`);
  const schema = procedure.input instanceof z.ZodType ? procedure.input : undefined;
  const parsed = schema ? schema.safeParse(args) : { success: true as const, data: undefined };
  if (!parsed.success)
    throw new StruktError(
      'INVALID_INPUT',
      `Those arguments don't fit: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`,
    );
  const call = routerCall(ctx);
  const tier = procedure.meta!.tier!;
  const who = agent ? `An outside agent (${agent})` : 'An outside agent';
  ctx.core.events.append({
    type: 'outside.called',
    data: { tool, tier, ...(agent ? { agent } : {}) },
  });
  if (tier === 'read') return { text: text(await call(procedure.path, parsed.data)) };

  // Confirm: the same card a space's agent gets for a change, in Needs you.
  let data = parsed.data as Record<string, unknown>;
  if (procedure.path === 'spaces.message' && typeof data.text === 'string')
    data = { ...data, text: `${who} sent this through Strukt's MCP server:\n\n${data.text}` };
  const spaceId =
    typeof data.toSpaceId === 'string'
      ? data.toSpaceId
      : typeof data.spaceId === 'string'
        ? data.spaceId
        : null;
  const card = ctx.core.inbox.add({
    kind: 'approval',
    spaceId,
    title: `${who} asks: ${procedure.meta!.title ?? procedure.path}`,
    body: procedure.meta!.description ?? '',
    detail: JSON.stringify(data, null, 2),
    blocking: true,
  });
  void ctx.core.inbox.wait(card.id).then(
    async (answer) => {
      if (answer?.allow !== true) return;
      try {
        await call(procedure.path, data);
      } catch (error) {
        ctx.log.warn({ err: error, path: procedure.path }, 'an allowed outside call failed');
      }
    },
    () => undefined,
  );
  return {
    text: `Asked the user in Strukt to allow "${procedure.meta!.title ?? procedure.path}". Nothing has run yet. It runs once they allow it.`,
    asked: { cardId: card.id },
  };
}

export const OutsideCallersInput = z
  .object({ limit: z.number().int().min(1).max(50).default(10) })
  .strict()
  .default({ limit: 10 });

/** An outside agent that called Strukt's MCP server, from the `outside.called` events. */
export interface OutsideCaller {
  /** The name it gave, or null when it gave none. */
  agent: string | null;
  calls: number;
  /** How many of those asked you first (a message). */
  asked: number;
  lastAt: number;
  lastTool: string;
}

/** How many recent calls the callers list reads. */
const CALLERS_WINDOW = 1_000;

/**
 * The agents that called most recently, newest first, from the last calls in the event log.
 * Works with the server off too, so you can see who used it.
 */
export function outsideCallers(
  ctx: ApiContext,
  input: z.input<typeof OutsideCallersInput> = {},
): OutsideCaller[] {
  const { limit } = OutsideCallersInput.parse(input);
  const byAgent = new Map<string | null, OutsideCaller>();
  for (const e of ctx.core.events.list({ types: ['outside.called'], newest: true, limit: CALLERS_WINDOW })) {
    const agent = typeof e.data.agent === 'string' ? e.data.agent : null;
    const asked = e.data.tier === 'confirm' ? 1 : 0;
    const seen = byAgent.get(agent);
    if (seen) {
      seen.calls += 1;
      seen.asked += asked;
    } else
      byAgent.set(agent, {
        agent,
        calls: 1,
        asked,
        lastAt: e.at,
        lastTool: typeof e.data.tool === 'string' ? e.data.tool : '',
      });
  }
  return [...byAgent.values()].slice(0, limit);
}
