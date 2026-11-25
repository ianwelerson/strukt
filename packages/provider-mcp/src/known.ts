import type { CategoryId } from './categories';
import type { McpTool } from './connect';
import { checkMapping, fitOf, type Mapping } from './mapping';

/**
 * Hosted servers Strukt knows, with how their tools map onto a kind. Each server can list more
 * than one way: its tools changed names over time. A known mapping is only used when the server
 * lists every tool it names, with the arguments it passes (checked against the tools as listed).
 */
export interface KnownServer {
  /** The service, for messages. */
  name: string;
  category: CategoryId;
  /** Matches the server's address. */
  url: RegExp;
  mappings: Mapping['actions'][];
}

export const KNOWN_SERVERS: readonly KnownServer[] = [
  {
    name: 'Linear',
    category: 'tracker',
    url: /^https:\/\/mcp\.linear\.app\//,
    mappings: [
      {
        listAssigned: { tool: 'list_issues', args: { assignee: 'me' } },
        getItem: { tool: 'get_issue', args: { id: '{{key}}' } },
        comment: { tool: 'save_comment', args: { issueId: '{{key}}', body: '{{body}}' } },
        comments: { tool: 'list_comments', args: { issueId: '{{key}}' } },
        deleteComment: { tool: 'delete_comment', args: { id: '{{commentId}}' } },
        statuses: { tool: 'list_issue_statuses', args: { team: '{{container}}' } },
        setStatus: { tool: 'save_issue', args: { id: '{{key}}', state: '{{statusId}}' } },
        setTitle: { tool: 'save_issue', args: { id: '{{key}}', title: '{{title}}' } },
        setPriority: { tool: 'save_issue', args: { id: '{{key}}', priority: '{{priorityNumber}}' } },
        setAssignee: { tool: 'save_issue', args: { id: '{{key}}', assignee: '{{assignee}}' } },
        users: { tool: 'list_users', args: { team: '{{container}}' } },
        createItem: {
          tool: 'save_issue',
          args: { title: '{{title}}', description: '{{description}}', team: '{{container}}' },
        },
        containers: { tool: 'list_teams', args: {} },
      },
      {
        listAssigned: { tool: 'list_my_issues', args: {} },
        getItem: { tool: 'get_issue', args: { id: '{{key}}' } },
        comment: { tool: 'create_comment', args: { issueId: '{{key}}', body: '{{body}}' } },
        statuses: { tool: 'list_issue_statuses', args: { teamId: '{{container}}' } },
        setStatus: { tool: 'update_issue', args: { id: '{{key}}', stateId: '{{statusId}}' } },
        setTitle: { tool: 'update_issue', args: { id: '{{key}}', title: '{{title}}' } },
        setPriority: { tool: 'update_issue', args: { id: '{{key}}', priority: '{{priorityNumber}}' } },
        setAssignee: { tool: 'update_issue', args: { id: '{{key}}', assigneeId: '{{assignee}}' } },
        users: { tool: 'list_users', args: {} },
        createItem: {
          tool: 'create_issue',
          args: { title: '{{title}}', description: '{{description}}', teamId: '{{container}}' },
        },
        containers: { tool: 'list_teams', args: {} },
      },
    ],
  },
];

export const knownServerFor = (url: string | null | undefined): KnownServer | undefined =>
  url ? KNOWN_SERVERS.find((k) => k.url.test(url)) : undefined;

/**
 * The known mapping for a server, as far as its tools allow: the first way whose every tool is
 * there as named, else the one that fits best with the actions whose tools are missing left out.
 * Null when the server isn't known or none of its tools match.
 */
export function knownMapping(
  url: string | null | undefined,
  tools: readonly McpTool[],
  category?: CategoryId,
): Mapping | null {
  const known = knownServerFor(url);
  if (!known || (category && category !== known.category)) return null;
  let best: Mapping | null = null;
  for (const actions of known.mappings) {
    // Keep only the actions that check out against the tools as listed.
    const kept: Mapping['actions'] = {};
    for (const [id, a] of Object.entries(actions)) {
      if (!checkMapping({ category: known.category, actions: { [id]: a } }, tools).length) kept[id] = a;
    }
    const m: Mapping = { category: known.category, actions: kept };
    if (Object.keys(kept).length === Object.keys(actions).length) return m;
    if (!best || fitOf(m).found > fitOf(best).found) best = m;
  }
  return best && Object.keys(best.actions).length ? best : null;
}

/**
 * A saved mapping with the actions a known server added since it was saved (its comments, say),
 * where the server lists their tools. Actions you mapped are kept as they are.
 */
export function withKnownActions(
  mapping: Mapping,
  url: string | null | undefined,
  tools: readonly McpTool[],
): Mapping {
  const known = knownMapping(url, tools, mapping.category as CategoryId);
  if (!known) return mapping;
  const added = Object.entries(known.actions).filter(([id]) => !mapping.actions[id]);
  return added.length
    ? { ...mapping, actions: { ...mapping.actions, ...Object.fromEntries(added) } }
    : mapping;
}
