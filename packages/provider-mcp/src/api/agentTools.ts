import type { HostTool, HostToolResult } from '@strukt/providers';
import { z } from 'zod';
import { ServerId } from '../config';
import type { AgentApiSource, McpHost } from '../host';

/**
 * API sources for an agent (ADR 0028): each one is a tool Strukt runs in its own process, in
 * the session's `strukt` tools. The agent sends only plain query values. The call runs in the
 * engine, through the host's connection, so the key is filled in here and never reaches the
 * agent's process, its environment, its arguments or its transcript. What comes back has every
 * secret value taken out, as it does for dashboards.
 *
 * GET only reads and runs at once. Any other method can change things, so it asks you first:
 * `ask` shows the card (an approval in a space's Inbox, a confirmation card in a chat).
 */

/** The tool name an API source gets: `api_<id>`, letters, digits, `_` and `-` only. */
export const apiSourceToolName = (id: string): string =>
  `api_${id.replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 64);

/** What the agent may pass: plain query values, like a date range. */
export const ApiSourceArgs = z
  .object({
    query: z
      .record(z.string().max(64), z.union([z.string().max(2000), z.number(), z.boolean()]))
      .optional()
      .describe(
        "Plain query parameters for this call, like a date range. They're added to the source's own. The sign-in and secret parameters can't be changed.",
      ),
  })
  .strict();

/**
 * A confirmed call from a chat's card (`mcp.callApi`): the source, the agent's query values, and
 * the project whose chat asked (none: Home, which reaches app-wide sources only).
 */
export const CallApiInput = z
  .object({
    id: ServerId,
    query: ApiSourceArgs.shape.query,
    projectId: z.string().min(1).max(64).optional(),
  })
  .strict();
export type CallApiInput = z.input<typeof CallApiInput>;

/** One call that can change things, as you see it before you allow it. */
export interface ApiCallRequest {
  source: AgentApiSource;
  /** The plain query values the agent passes. */
  query: Record<string, string | number | boolean>;
  /** The request in words: the method, the address and the query values given. */
  line: string;
}

/**
 * Asks you before a call that can change things. `allow` runs it now, `deny` refuses it, and
 * a text answers the agent at once (a chat's card: it hears the outcome with your next message).
 */
export type ApiCallAsk = (request: ApiCallRequest) => Promise<'allow' | 'deny' | { text: string }>;

/** The request line with the agent's own query values added. Secret values stay `<secret>`. */
export function apiCallLine(source: AgentApiSource, query: ApiCallRequest['query']): string {
  const extra = Object.entries(query)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  if (!extra) return source.request;
  return `${source.request}${source.request.includes('?') ? '&' : '?'}${extra}`;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The tools for one session's API sources, with the reach of `projectId` (none: app-wide only). */
export function apiSourceTools(
  host: Pick<McpHost, 'agentApiSources' | 'callApiSource'>,
  projectId: string | undefined,
  options: { ask: ApiCallAsk },
): HostTool[] {
  return host.agentApiSources(projectId).map((source): HostTool => ({
    name: apiSourceToolName(source.id),
    description: `${source.name}, an API source: ${source.description}${
      source.readOnly ? '' : ' Asks the user first: nothing is sent until they allow this exact call.'
    }`,
    input: ApiSourceArgs,
    readOnly: source.readOnly,
    async run(args): Promise<HostToolResult> {
      const parsed = ApiSourceArgs.safeParse(args);
      if (!parsed.success)
        return {
          text: `Those arguments don't fit: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`,
          isError: true,
        };
      const query = parsed.data.query ?? {};
      try {
        if (!source.readOnly) {
          const answer = await options.ask({ source, query, line: apiCallLine(source, query) });
          if (answer === 'deny')
            return {
              text: `The user didn't allow ${source.method} to ${source.name}. Nothing was sent. Don't try again unless they ask.`,
              isError: true,
            };
          if (answer !== 'allow') return { text: answer.text };
        }
        const result = await host.callApiSource(source.id, { query }, projectId);
        return { text: result.text };
      } catch (error) {
        // The host's words, with every secret value already taken out.
        return { text: errorText(error), isError: true };
      }
    },
  }));
}

/** What the agent is told about its API sources: one line each, by tool name. Empty when none. */
export function apiSourceInstructions(sources: readonly AgentApiSource[], server = 'strukt'): string {
  if (!sources.length) return '';
  return [
    "API sources in this session, served by Strukt: it adds the sign-in itself, so you never see or need a key. Pass only plain query values. Calls that aren't GET ask the user first.",
    ...sources.map(
      (s) =>
        `- mcp__${server}__${apiSourceToolName(s.id)}: ${s.name}, ${s.readOnly ? 'only reads' : `${s.method}, asks first`} (${s.request}).`,
    ),
  ].join('\n');
}
