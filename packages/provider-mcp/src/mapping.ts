import type { SmallModelProvider } from '@strukt/providers';
import { z } from 'zod';
import { categoryOf, type CategoryId } from './categories';
import type { McpTool } from './connect';

/**
 * How a category's actions map onto a server's tools. Each mapped action names one tool and
 * an argument template: values are text with placeholders (`{{key}}`) filled in per call.
 */
export const ActionMapping = z
  .object({
    tool: z.string().min(1).max(200),
    args: z.record(z.string().max(100), z.string().max(2000)).default({}),
  })
  .strict();
export type ActionMapping = z.infer<typeof ActionMapping>;

export const Mapping = z
  .object({
    category: z.string().min(1).max(40),
    actions: z.record(z.string().max(60), ActionMapping).default({}),
  })
  .strict();
export type Mapping = z.infer<typeof Mapping>;

export interface Fit {
  found: number;
  total: number;
  /** "4 of 5 tracker actions" */
  label: string;
  /** Every required action is mapped. */
  usable: boolean;
}

/** A proposal you confirm: the mapping, where each action came from, and its fit. */
export interface MappingProposal {
  mapping: Mapping;
  sources: Record<string, 'heuristic' | 'model' | 'known'>;
  fit: Fit;
  /** Why the small model's answer wasn't used, when it wasn't. */
  modelNote: string | null;
}

export function fitOf(mapping: Mapping): Fit {
  const category = categoryOf(mapping.category);
  const counted = category.actions.filter((a) => !a.extra);
  const total = counted.length;
  const found = counted.filter((a) => mapping.actions[a.id]).length;
  const usable = category.actions.filter((a) => a.required).every((a) => mapping.actions[a.id]);
  return {
    found,
    total,
    label: total ? `${found} of ${total} ${category.noun}` : 'No actions to map',
    usable: total > 0 && usable,
  };
}

const props = (tool: McpTool): string[] =>
  Object.keys(((tool.inputSchema as { properties?: object }).properties ?? {}) as object);
const requiredOf = (tool: McpTool): string[] =>
  ((tool.inputSchema as { required?: unknown }).required as string[] | undefined) ?? [];

/** The first property whose name matches, in the order of `names`. */
function prop(tool: McpTool, names: RegExp[]): string | undefined {
  const all = props(tool);
  for (const re of names) {
    const hit = all.find((p) => re.test(p));
    if (hit) return hit;
  }
  return undefined;
}

const KEY_PROP = [
  /^(issue|ticket|task|item)_?(key|id(entifier)?)$/i,
  /^key$/i,
  /^id(entifier)?$/i,
  /^number$/i,
];
const BODY_PROP = [/^(comment|body|text|content|message|markdown)$/i];
const STATUS_PROP = [/^transition_?id$/i, /^status_?id$/i, /^state_?id$/i, /^(transition|status|state)$/i];

/** A tool that updates an item: `update_issue`, `save_issue`, `edit_ticket`. */
const UPDATE_TOOL = /^(\w+_)?(update|save|edit|modify)_?(issue|ticket|task|item)$/i;
/** Actions that may use a tool another action uses already (one update tool, many fields). */
const SHARED_ACTIONS = new Set(['setTitle', 'setPriority', 'setAssignee']);

/** The property takes a number in the tool's schema. */
function isNumeric(tool: McpTool, name: string): boolean {
  const p = ((tool.inputSchema as { properties?: Record<string, { type?: unknown }> }).properties ?? {})[
    name
  ];
  const type = p?.type;
  return (
    type === 'number' ||
    type === 'integer' ||
    (Array.isArray(type) && type.some((x) => x === 'number' || x === 'integer'))
  );
}

interface Rule {
  tool: RegExp;
  /** Builds the args, or null when the tool can't take what the action needs. */
  args: (tool: McpTool) => Record<string, string> | null;
}

const withKey = (extra?: (t: McpTool) => Record<string, string> | null) => (t: McpTool) => {
  const key = prop(t, KEY_PROP);
  if (!key) return null;
  const more = extra ? extra(t) : {};
  return more ? { [key]: '{{key}}', ...more } : null;
};

const RULES: Partial<Record<CategoryId, Record<string, Rule[]>>> = {
  tracker: {
    listAssigned: [
      {
        tool: /(assigned|my_?(issues|tickets|tasks|work))/i,
        args: () => ({}),
      },
      {
        tool: /search.*(issue|ticket|task)|(issue|ticket|task).*search|^(\w+_)?search$|list_?(issues|tickets|tasks)/i,
        args: (t) => {
          const jql = prop(t, [/^jql$/i]);
          if (jql)
            return { [jql]: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC' };
          const assignee = prop(t, [/^assignee(_?id)?$/i]);
          if (assignee) return { [assignee]: 'me' };
          const q = prop(t, [/^(query|q|filter)$/i]);
          return q ? { [q]: 'assignee:me is:open' } : null;
        },
      },
    ],
    getItem: [{ tool: /^(\w+_)?get_?(issue|ticket|task|item)$|(issue|ticket|task)_?get$/i, args: withKey() }],
    comment: [
      {
        tool: /comment/i,
        args: withKey((t) => {
          const body = prop(t, BODY_PROP);
          return body ? { [body]: '{{body}}' } : null;
        }),
      },
    ],
    comments: [{ tool: /^(\w+_)?(list|get)_?(\w+_)?comments$/i, args: withKey() }],
    deleteComment: [
      {
        tool: /^(\w+_)?(delete|remove)_?comment$/i,
        args: (t) => {
          const id = prop(t, [/^comment_?id$/i, /^id$/i]);
          return id ? { [id]: '{{commentId}}' } : null;
        },
      },
    ],
    statuses: [
      {
        tool: /(get|list)_?(\w+_)?(transitions|statuses|states)/i,
        args: (t) => {
          // Statuses listed per team or project, or per item (transitions).
          const team = prop(t, [/^team(_?(id|key))?$/i, /^project(_?(id|key))?$/i]);
          if (team) return { [team]: '{{container}}' };
          return withKey()(t) ?? {};
        },
      },
    ],
    createItem: [
      {
        tool: /^(\w+_)?create_?(issue|ticket|task|item)$/i,
        args: (t) => {
          const title = prop(t, [/^(title|summary|name)$/i]);
          if (!title) return null;
          const body = prop(t, [/^(description|body|content|text)$/i]);
          const where = prop(t, [/^team(_?(id|key))?$/i, /^project(_?(id|key))?$/i]);
          return {
            [title]: '{{title}}',
            ...(body ? { [body]: '{{description}}' } : {}),
            ...(where ? { [where]: '{{container}}' } : {}),
          };
        },
      },
    ],
    // `jira_get_all_projects` is mcp-atlassian's name for it.
    containers: [{ tool: /^(\w+_)?(list|get)_?(all_?)?(teams|projects)$/i, args: () => ({}) }],
    // One update tool often changes every field (and the status): these may share it.
    setTitle: [
      {
        tool: UPDATE_TOOL,
        args: withKey((t) => {
          const title = prop(t, [/^(title|summary|name)$/i]);
          return title ? { [title]: '{{title}}' } : null;
        }),
      },
    ],
    setPriority: [
      {
        tool: UPDATE_TOOL,
        args: withKey((t) => {
          const p = prop(t, [/^priority(_?(id|level|value))?$/i]);
          if (!p) return null;
          return { [p]: isNumeric(t, p) ? '{{priorityNumber}}' : '{{priority}}' };
        }),
      },
    ],
    setAssignee: [
      {
        tool: UPDATE_TOOL,
        args: withKey((t) => {
          const a = prop(t, [/^assignee(_?(id|email|name))?$/i, /^(owner|assigned_?to)(_?id)?$/i]);
          return a ? { [a]: '{{assignee}}' } : null;
        }),
      },
    ],
    users: [
      {
        tool: /^(\w+_)?(list|get|search)_?(users|members|people)$/i,
        args: (t) => {
          const team = prop(t, [/^team(_?(id|key))?$/i, /^project(_?(id|key))?$/i]);
          return team ? { [team]: '{{container}}' } : {};
        },
      },
    ],
    setStatus: [
      {
        tool: /transition_?(issue|ticket)?$|(set|update|change|move)_?(status|state)|transition/i,
        args: withKey((t) => {
          const s = prop(t, STATUS_PROP);
          return s ? { [s]: '{{statusId}}' } : null;
        }),
      },
    ],
  },
  observability: {
    searchLogs: [{ tool: /(search|query)_?logs?|logs?_?(search|query)/i, args: (t) => one(t, 'query') }],
    listIncidents: [{ tool: /incidents?/i, args: () => ({}) }],
  },
  docs: {
    search: [{ tool: /search/i, args: (t) => one(t, 'query') }],
    getPage: [{ tool: /(get|read)_?(page|doc)/i, args: (t) => one(t, 'id', [/^(page_?)?id$/i]) }],
  },
  email: { send: [{ tool: /send/i, args: () => ({}) }] },
  design: {
    getFile: [{ tool: /(get|read)_?file/i, args: (t) => one(t, 'file', [/file/i]) }],
    getFrame: [{ tool: /(frame|node)/i, args: () => ({}) }],
  },
};

function one(t: McpTool, input: string, names: RegExp[] = [/^(query|q|search|text)$/i]) {
  const p = prop(t, names);
  return p ? { [p]: `{{${input}}}` } : null;
}

/** Name heuristics: for each action, the first tool whose name fits and that takes its inputs. */
export function heuristicMapping(category: CategoryId, tools: readonly McpTool[]): Mapping {
  const rules = RULES[category] ?? {};
  const actions: Mapping['actions'] = {};
  const used = new Set<string>();
  for (const action of categoryOf(category).actions) {
    for (const rule of rules[action.id] ?? []) {
      const shared = SHARED_ACTIONS.has(action.id);
      const hit = tools
        .filter((t) => (shared || !used.has(t.name)) && rule.tool.test(t.name))
        .map((t) => ({ t, args: rule.args(t) }))
        .find((x) => x.args);
      if (hit?.args) {
        actions[action.id] = { tool: hit.t.name, args: hit.args };
        if (!shared) used.add(hit.t.name);
        break;
      }
    }
  }
  return { category, actions };
}

/** Problems with a mapping against the server's tools; empty when it can be used. */
export function checkMapping(mapping: Mapping, tools: readonly McpTool[]): string[] {
  const category = categoryOf(mapping.category);
  const problems: string[] = [];
  for (const [id, a] of Object.entries(mapping.actions)) {
    const action = category.actions.find((x) => x.id === id);
    if (!action) {
      problems.push(`${id} isn’t a ${category.label.toLowerCase()} action.`);
      continue;
    }
    const tool = tools.find((t) => t.name === a.tool);
    if (!tool) {
      problems.push(`${action.label}: the server has no tool called ${a.tool}.`);
      continue;
    }
    const known = props(tool);
    const unknown = Object.keys(a.args).filter((k) => known.length && !known.includes(k));
    if (unknown.length) problems.push(`${action.label}: ${a.tool} takes no ${unknown.join(', ')}.`);
    const missing = requiredOf(tool).filter((k) => !(k in a.args));
    if (missing.length) problems.push(`${action.label}: ${a.tool} needs ${missing.join(', ')}.`);
    for (const v of Object.values(a.args))
      for (const m of v.matchAll(/\{\{(\w+)\}\}/g))
        if (!action.inputs.includes(m[1]!))
          problems.push(`${action.label}: it has no {{${m[1]}}} to fill in.`);
  }
  return problems;
}

const MODEL_SCHEMA = {
  type: 'object',
  properties: {
    actions: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: {
          tool: { type: 'string' },
          args: { type: 'object', additionalProperties: { type: 'string' } },
        },
        required: ['tool', 'args'],
      },
    },
  },
  required: ['actions'],
} as const;

/**
 * Proposes a mapping: name heuristics first, then the small model (when there is one) maps the
 * actions onto tools with argument templates. Only checked answers are used, action by action;
 * the rest keep the heuristic's. You confirm the result before anything uses it.
 */
export async function proposeMapping(
  category: CategoryId,
  tools: readonly McpTool[],
  smallModel?: SmallModelProvider,
): Promise<MappingProposal> {
  const base = heuristicMapping(category, tools);
  const sources: MappingProposal['sources'] = Object.fromEntries(
    Object.keys(base.actions).map((k) => [k, 'heuristic' as const]),
  );
  const cat = categoryOf(category);
  let modelNote: string | null = null;
  if (smallModel && cat.actions.length && tools.length) {
    try {
      const result = await smallModel.complete({
        system:
          'You map the actions an app needs onto the tools of an MCP server. Answer only with JSON. ' +
          'For each action you can map, give the tool name and an argument template: argument names from ' +
          "the tool's schema, with values that may use the action's placeholders in double braces. " +
          'Leave out actions no tool can do.',
        prompt: JSON.stringify({
          category: cat.label,
          actions: cat.actions.map((a) => ({ id: a.id, does: a.label, placeholders: a.inputs })),
          tools: tools.slice(0, 80).map((t) => ({
            name: t.name,
            description: t.description.slice(0, 300),
            arguments: (t.inputSchema as { properties?: unknown }).properties ?? {},
            required: requiredOf(t),
          })),
          heuristicGuess: base.actions,
        }),
        schema: MODEL_SCHEMA as unknown as Record<string, unknown>,
        maxTokens: 1500,
      });
      const parsed = z
        .object({ actions: z.record(z.string(), ActionMapping) })
        .safeParse(JSON.parse(result.text));
      if (!parsed.success) modelNote = 'The small model’s answer wasn’t a mapping.';
      else {
        let rejected = 0;
        for (const [id, a] of Object.entries(parsed.data.actions)) {
          const one: Mapping = { category, actions: { [id]: a } };
          if (checkMapping(one, tools).length) {
            rejected++;
            continue;
          }
          base.actions[id] = a;
          sources[id] = 'model';
        }
        if (rejected) modelNote = `${rejected} of the small model’s suggestions didn’t fit the tools.`;
      }
    } catch (error) {
      modelNote = `The small model couldn’t help: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return { mapping: base, sources, fit: fitOf(base), modelNote };
}

/** Fills an action's argument template. */
export function renderArgs(args: Readonly<Record<string, string>>, values: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(args).map(([k, v]) => [
      k,
      v.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? ''),
    ]),
  );
}
