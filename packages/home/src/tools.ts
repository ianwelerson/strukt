/**
 * Home's tools, made from the router (D12.1). Each procedure's meta decides what Home may do:
 * `read` tools run at once, `confirm` tools only make a confirmation card, and `never`
 * procedures are left out. Procedures of a feature you turned off are left out too.
 */
import type { HostTool, HostToolResult } from '@strukt/providers';
import type { FeatureId } from '@strukt/shared';
import { z } from 'zod';

export type Tier = 'read' | 'confirm' | 'never';

/** One router procedure, as `@strukt/api`'s `listProcedures` describes it. */
export interface RouterProcedure {
  path: string;
  kind: 'query' | 'mutation' | 'subscription';
  meta:
    | {
        tier?: Tier;
        title?: string;
        description?: string;
        /** A read procedure whose answer goes on the confirmation card (it runs first). */
        card?: string;
      }
    | undefined;
  /** The input's zod schema, if it takes input. */
  input: unknown;
}

/** Runs a router procedure with this input, as you would from a window. */
export type CallProcedure = (path: string, input: unknown) => Promise<unknown>;

/** The tool name Home sees for a procedure: `queue.addBrief` → `queue_addBrief`. */
export const toolNameOf = (path: string) => path.replace(/\./g, '_');

/** Router groups that belong to a feature you can turn off. */
const FEATURE_OF_GROUP: Record<string, FeatureId> = {
  queue: 'work',
  work: 'work',
  codeReview: 'reviews',
  activity: 'activity',
  skills: 'skills',
  travel: 'travel',
  today: 'today',
  calendar: 'today',
  meetings: 'today',
  standup: 'today',
  focus: 'today',
  day: 'today',
  people: 'people',
};
/** Paths of a feature's group that work with the feature off: offline is always detected. */
const ALWAYS_ON = new Set(['travel.status']);
/** Activity procedures that belong to the time sheet. */
const TIME_PATHS = new Set(['activity.time', 'activity.timeRange', 'presence.beat', 'presence.active']);

/** The feature a procedure belongs to, if it can be turned off. */
export function featureOf(path: string): FeatureId | null {
  if (TIME_PATHS.has(path)) return 'time';
  if (ALWAYS_ON.has(path)) return null;
  return FEATURE_OF_GROUP[path.split('.')[0]!] ?? null;
}

/** Most of what a tool answers is JSON; long answers are cut so a turn stays small. */
export const MAX_TOOL_TEXT = 24_000;

export function toolText(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value, null, 1) ?? 'null');
  return text.length > MAX_TOOL_TEXT
    ? `${text.slice(0, MAX_TOOL_TEXT)}\n… (cut: ${text.length} characters)`
    : text;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What a `confirm` tool does instead of running: shows you a card. */
export type RequestConfirmation = (
  procedure: RouterProcedure & { meta: { title: string; description: string; card?: string } },
  input: Record<string, unknown>,
) => Promise<{ actionId: string }>;

export interface RouterToolsOptions {
  call: CallProcedure;
  confirm: RequestConfirmation;
  /** Features that are on. Tools of the others are left out. */
  features: (id: FeatureId) => boolean;
  /** Paths Home never gets as tools (its own chat, for one). */
  exclude?: (path: string) => boolean;
  /**
   * Why a `confirm` call is refused before any card, or null to ask as usual: a push or PR for
   * a project with no checks is the user's to do (ADR 0007, 9 November 2026).
   */
  refuse?: (path: string, input: unknown) => string | null;
}

/** Procedures that push a space or open or update its PR. */
export const PUSH_PATHS: ReadonlySet<string> = new Set([
  'spaces.push',
  'prs.open',
  'prs.update',
  'prs.updateBranch',
  'prs.retarget',
]);

/** The procedures Home gets a tool for, before features are applied. */
export function homeToolProcedures(procedures: readonly RouterProcedure[]): RouterProcedure[] {
  return procedures.filter((p) => p.kind !== 'subscription' && p.meta?.tier && p.meta.tier !== 'never');
}

/** The router as host tools for Home's session. */
export function routerTools(procedures: readonly RouterProcedure[], options: RouterToolsOptions): HostTool[] {
  return homeToolProcedures(procedures)
    .filter((p) => !options.exclude?.(p.path))
    .filter((p) => {
      const feature = featureOf(p.path);
      return !feature || options.features(feature);
    })
    .map((p) => {
      const meta = {
        title: p.meta!.title ?? p.path,
        description: p.meta!.description ?? '',
        ...(p.meta!.card ? { card: p.meta!.card } : {}),
      };
      const tier = p.meta!.tier!;
      const schema = p.input instanceof z.ZodType ? p.input : undefined;
      return {
        name: toolNameOf(p.path),
        description:
          tier === 'confirm'
            ? `${meta.title}. ${meta.description} Asks the user first: calling it shows a confirmation card and runs nothing until they confirm.`
            : `${meta.title}. ${meta.description}`,
        input: schema ?? z.object({}),
        readOnly: tier === 'read',
        async run(args: Record<string, unknown>): Promise<HostToolResult> {
          const parsed = schema ? schema.safeParse(args) : { success: true as const, data: undefined };
          if (!parsed.success)
            return {
              text: `Those arguments don't fit: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`,
              isError: true,
            };
          try {
            if (tier === 'read') return { text: toolText(await options.call(p.path, parsed.data)) };
            const refused = options.refuse?.(p.path, parsed.data);
            if (refused) return { text: refused, isError: true };
            const { actionId } = await options.confirm({ ...p, meta }, args);
            return {
              text: `Asked the user to confirm "${meta.title}" (card ${actionId}). Nothing has run yet. You will hear whether they confirmed it with their next message; don't ask again.`,
            };
          } catch (error) {
            return { text: errorText(error), isError: true };
          }
        },
      } satisfies HostTool;
    });
}
