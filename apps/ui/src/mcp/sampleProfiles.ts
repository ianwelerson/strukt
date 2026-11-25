/** What What it gives you shows in a plain browser (no engine): profiles of the sample servers. */
import type { McpProfileView, ProfileTool } from '../work/mcpTypes';

const t = (name: string, kind: ProfileTool['kind'], destructive = false): ProfileTool => ({
  name,
  label: name.replace(/_/g, ' '),
  description: '',
  kind,
  destructive,
  required: [],
});
const many = (prefix: string, n: number, kind: ProfileTool['kind']) =>
  Array.from({ length: n }, (_, i) => t(`${prefix}_${i + 1}`, kind));

function profile(
  p: Omit<McpProfileView, 'counts' | 'title' | 'checkedAt' | 'resources'> & {
    resources?: McpProfileView['resources'];
  },
): McpProfileView {
  const resources = p.resources ?? [];
  return {
    ...p,
    title: null,
    checkedAt: Date.now(),
    resources,
    counts: {
      tools: p.reads.length + p.writes.length + p.lookups.length,
      reads: p.reads.length,
      writes: p.writes.length,
      lookups: p.lookups.length,
      resources: resources.length,
    },
  };
}

export const SAMPLE_PROFILES: Record<string, McpProfileView> = {
  linear: profile({
    id: 'linear',
    displayName: 'Linear',
    category: 'tracker',
    categoryFrom: 'tools',
    description: 'Issues, projects and comments in your Linear workspace.',
    reads: [],
    lookups: [
      t('list_issues', 'lookup'),
      t('get_issue', 'lookup'),
      t('list_projects', 'lookup'),
      t('list_issue_statuses', 'lookup'),
      ...many('list', 5, 'lookup'),
    ],
    writes: [
      t('save_issue', 'write'),
      t('save_comment', 'write'),
      t('save_project', 'write'),
      ...many('save', 6, 'write'),
    ],
    operations: [
      { id: 'search', label: 'Search issues', tools: ['list_issues'], write: false },
      { id: 'read', label: 'Read an issue’s details', tools: ['get_issue'], write: false },
      { id: 'create', label: 'Create issues', tools: ['save_issue'], write: true },
      { id: 'status', label: 'Update an issue’s status', tools: ['save_issue'], write: true },
      { id: 'comment', label: 'Comment on issues', tools: ['save_comment'], write: true },
      { id: 'projects', label: 'See projects', tools: ['list_projects'], write: false },
    ],
    containers: [{ label: 'Projects', tool: 'list_projects' }],
    dashboard: [
      { ref: 'list_issues', label: 'List issues', kind: 'tool', asksFirst: true },
      { ref: 'list_projects', label: 'List projects', kind: 'tool', asksFirst: true },
    ],
    signIn: { kind: 'oauth', secrets: [], scopes: [] },
  }),
  betterstack: profile({
    id: 'betterstack',
    displayName: 'Better Stack',
    category: 'observability',
    categoryFrom: 'tools',
    description: 'Monitors, incidents and logs.',
    reads: [
      t('monitors', 'read'),
      t('incidents', 'read'),
      t('monitor_availability', 'read'),
      ...many('query', 11, 'read'),
    ],
    writes: [
      t('create_monitor', 'write'),
      t('acknowledge_incident', 'write'),
      t('remove_monitor', 'write', true),
      ...many('update', 3, 'write'),
    ],
    lookups: [t('documentation', 'lookup'), t('search_logs', 'lookup')],
    operations: [
      { id: 'logs', label: 'Search logs', tools: ['search_logs'], write: false },
      { id: 'incidents', label: 'See incidents and errors', tools: ['incidents'], write: false },
    ],
    containers: [{ label: 'Teams', tool: 'teams' }],
    dashboard: [
      { ref: 'monitors', label: 'Monitors', kind: 'tool', asksFirst: false },
      { ref: 'incidents', label: 'Incidents', kind: 'tool', asksFirst: false },
      { ref: 'monitor_availability', label: 'Monitor availability', kind: 'tool', asksFirst: false },
    ],
    signIn: { kind: 'none', secrets: [], scopes: [] },
  }),
  vercel: profile({
    id: 'vercel',
    displayName: 'Vercel',
    category: 'code_host',
    categoryFrom: 'tools',
    description: 'Deployments, projects and logs of your teams.',
    reads: [
      t('list_deployments', 'read'),
      t('get_deployment', 'read'),
      t('list_projects', 'read'),
      ...many('get', 38, 'read'),
    ],
    writes: [t('create_deployment', 'write'), t('update_project', 'write'), ...many('set', 25, 'write')],
    lookups: [t('search_docs', 'lookup'), ...many('find', 5, 'lookup')],
    operations: [
      { id: 'repos', label: 'Find repositories', tools: ['list_projects'], write: false },
      { id: 'pipelines', label: 'See pipelines and checks', tools: ['list_deployments'], write: false },
    ],
    containers: [
      { label: 'Workspaces', tool: 'list_teams' },
      { label: 'Projects', tool: 'list_projects' },
    ],
    dashboard: [
      { ref: 'list_deployments', label: 'List deployments', kind: 'tool', asksFirst: false },
      { ref: 'list_projects', label: 'List projects', kind: 'tool', asksFirst: false },
    ],
    signIn: { kind: 'oauth', secrets: [], scopes: ['read', 'deployments'] },
  }),
};
