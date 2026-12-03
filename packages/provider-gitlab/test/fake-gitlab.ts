/**
 * A fake GitLab API v4 for tests: one project (acme/harbor, and a project in a subgroup), its
 * merge requests, a pipeline's jobs, reviewers, approvals and discussions. It checks the token
 * and keeps the MRs it opens, so a draft reads back. Shapes follow GitLab's API docs.
 */
import {
  startFakeServer,
  type FakeRequest,
  type FakeResponse,
  type FakeServer,
} from '@strukt/providers/testing';
import type { GlJob, GlMergeRequest } from '../src';

export const TOKEN = 'glpat-fixtureToken0000000000';
export const WEB = 'https://gitlab.com';
/** acme/harbor, URL-encoded as GitLab takes a project path. */
export const PROJECT = 'acme%2Fharbor';

export const mr = (over: Partial<GlMergeRequest> = {}): GlMergeRequest => ({
  iid: 7,
  project_id: 42,
  web_url: `${WEB}/acme/harbor/-/merge_requests/7`,
  title: 'Add sign-in',
  description: 'Adds the sign-in page.',
  state: 'opened',
  draft: false,
  source_branch: 'feat/sign-in',
  target_branch: 'main',
  sha: 'abc123abc123abc123',
  author: { username: 'sam' },
  has_conflicts: false,
  detailed_merge_status: 'mergeable',
  diverged_commits_count: 2,
  changes_count: '3',
  head_pipeline: { id: 900, status: 'failed', web_url: `${WEB}/acme/harbor/-/pipelines/900`, project_id: 42 },
  reviewers: [{ id: 11, username: 'ana' }],
  updated_at: '2026-11-30T10:00:00Z',
  ...over,
});

export const JOBS: GlJob[] = [
  { id: 1, name: 'lint', stage: 'test', status: 'success', web_url: `${WEB}/acme/harbor/-/jobs/1` },
  {
    id: 2,
    name: 'unit',
    stage: 'test',
    status: 'failed',
    failure_reason: 'script_failure',
    web_url: `${WEB}/acme/harbor/-/jobs/2`,
  },
  { id: 3, name: 'deploy', stage: 'deploy', status: 'manual', allow_failure: true },
];

export interface FakeGitLab extends FakeServer {
  /** The MRs it holds, by iid. */
  mrs: Map<number, GlMergeRequest>;
}

/** Extra answers a test adds before the defaults, by `METHOD /path`. */
export type Overrides = Record<string, (req: FakeRequest) => FakeResponse>;

export async function startFakeGitLab(overrides: Overrides = {}): Promise<FakeGitLab> {
  const mrs = new Map<number, GlMergeRequest>([[7, mr()]]);
  const base = '/api/v4';
  const server = await startFakeServer((req) => {
    if (req.headers['private-token'] !== TOKEN) return { status: 401, body: { message: '401 Unauthorized' } };
    if (!req.path.startsWith(base)) return { status: 404, body: { message: '404 Not Found' } };
    const path = req.path.slice(base.length);
    const key = `${req.method} ${path}`;
    const own = overrides[key];
    if (own) return own(req);
    if (key === 'GET /user') return { body: { id: 5, username: 'you' } };
    if (key === `GET /projects/${PROJECT}`)
      return {
        body: {
          id: 42,
          path: 'harbor',
          path_with_namespace: 'acme/harbor',
          namespace: { full_path: 'acme' },
          default_branch: 'main',
          visibility: 'private',
          web_url: `${WEB}/acme/harbor`,
          http_url_to_repo: `${WEB}/acme/harbor.git`,
        },
      };
    if (key === `GET /projects/${PROJECT}/merge_requests`) {
      const branch = req.query.get('source_branch');
      return { body: [...mrs.values()].filter((m) => !branch || m.source_branch === branch) };
    }
    if (key === `POST /projects/${PROJECT}/merge_requests`) {
      const body = req.body as {
        source_branch: string;
        target_branch: string;
        title: string;
        description: string;
      };
      if ([...mrs.values()].some((m) => m.source_branch === body.source_branch && m.state === 'opened'))
        return {
          status: 409,
          body: { message: ['Another open merge request already exists for this source branch: !7'] },
        };
      const iid = Math.max(...mrs.keys()) + 1;
      const made = mr({
        iid,
        web_url: `${WEB}/acme/harbor/-/merge_requests/${iid}`,
        title: body.title,
        description: body.description,
        source_branch: body.source_branch,
        target_branch: body.target_branch,
        draft: /^(draft:|\[draft\]|\(draft\))/i.test(body.title),
        head_pipeline: null,
        reviewers: [],
        detailed_merge_status: 'checking',
      });
      mrs.set(iid, made);
      return { status: 201, body: made };
    }
    const one = path.match(/^\/projects\/acme%2Fharbor\/merge_requests\/(\d+)(\/[a-z_/]+)?$/);
    if (one) {
      const found = mrs.get(Number(one[1]));
      if (!found) return { status: 404, body: { message: '404 Not found' } };
      const rest = one[2] ?? '';
      if (req.method === 'GET' && !rest) return { body: found };
      if (req.method === 'PUT' && !rest) {
        const body = req.body as { title?: string; description?: string; target_branch?: string };
        const next = {
          ...found,
          ...(body.title !== undefined
            ? { title: body.title, draft: /^(draft:|\[draft\]|\(draft\))/i.test(body.title) }
            : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.target_branch !== undefined ? { target_branch: body.target_branch } : {}),
        };
        mrs.set(found.iid, next);
        return { body: next };
      }
      if (rest === '/reviewers')
        return { body: (found.reviewers ?? []).map((u) => ({ user: u, state: 'requested_changes' })) };
      if (rest === '/approvals') return { body: { approved_by: [], approvals_left: 0 } };
      if (rest === '/pipelines') return { body: [] };
      if (rest === '/discussions')
        return {
          body: [
            {
              id: 'd1',
              notes: [
                {
                  id: 100,
                  body: 'Please rename this.',
                  author: { username: 'ana' },
                  created_at: '2026-11-30T09:00:00Z',
                  position: { old_path: 'src/a.ts', new_path: 'src/a.ts', old_line: null, new_line: 12 },
                },
                {
                  id: 101,
                  body: 'Done.',
                  author: { username: 'sam' },
                  created_at: '2026-11-30T09:30:00Z',
                  position: { old_path: 'src/a.ts', new_path: 'src/a.ts', old_line: null, new_line: 12 },
                },
              ],
            },
            {
              id: 'd2',
              notes: [
                {
                  id: 102,
                  body: 'added 1 commit',
                  author: { username: 'sam' },
                  created_at: '2026-11-30T08:00:00Z',
                  system: true,
                },
              ],
            },
            {
              id: 'd3',
              notes: [
                {
                  id: 103,
                  body: 'Coverage went down.',
                  author: { username: 'project_42_bot_abc' },
                  created_at: '2026-11-30T08:30:00Z',
                },
              ],
            },
          ],
        };
    }
    if (key === `GET /projects/42/pipelines/900/jobs`) return { body: JOBS };
    if (key === 'GET /merge_requests')
      return {
        body: [
          {
            ...mr({ iid: 3, web_url: `${WEB}/acme/platform/api/-/merge_requests/3`, title: 'Fix cache' }),
          },
        ],
      };
    return { status: 404, body: { message: '404 Not Found' } };
  });
  return Object.assign(server, { mrs });
}
