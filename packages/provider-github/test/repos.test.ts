import { memorySecrets, SECRET_NAMES } from '@strukt/providers';
import { startFakeServer, type FakeServer } from '@strukt/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { createGitHubProvider } from '../src';

const TOKEN = 'ghp_fixtureToken000000000000000000000';
let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const ghRepo = (owner: string, name: string, extra: Record<string, unknown> = {}) => ({
  name,
  owner: { login: owner },
  description: null,
  private: true,
  html_url: `https://github.com/${owner}/${name}`,
  clone_url: `https://github.com/${owner}/${name}.git`,
  default_branch: 'main',
  pushed_at: '2026-11-01T10:00:00Z',
  ...extra,
});

async function repoServer() {
  const made: string[] = [];
  server = await startFakeServer((req) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, body: {} };
    const key = `${req.method} ${req.path}`;
    if (key === 'GET /user/repos') {
      const page = Number(req.query.get('page'));
      // A full first page, then a short second one: two calls, then it stops.
      return {
        body:
          page === 1
            ? Array.from({ length: 100 }, (_, i) => ghRepo('acme', `r${i}`))
            : page === 2
              ? [ghRepo('lena', 'pricing-lab', { fork: true, private: false })]
              : [],
      };
    }
    if (key === 'GET /user') return { body: { login: 'me' } };
    if (key === 'GET /user/orgs') return { body: [{ login: 'acme' }] };
    if (key === 'GET /repos/acme/taken') return { body: ghRepo('acme', 'taken') };
    if (key.startsWith('GET /repos/')) return { status: 404, body: { message: 'Not Found' } };
    if (req.method === 'POST' && (req.path === '/user/repos' || req.path === '/orgs/acme/repos')) {
      made.push(`${req.path} ${JSON.stringify(req.body)}`);
      const b = req.body as { name: string };
      return { status: 201, body: ghRepo(req.path === '/user/repos' ? 'me' : 'acme', b.name) };
    }
    if (key === 'POST /repos/acme/web/labels' && (req.body as { name: string }).name === 'bug')
      return { status: 422, body: { message: 'Validation Failed' } };
    made.push(`${key} ${JSON.stringify(req.body)}`);
    return { body: {} };
  });
  const gh = createGitHubProvider({
    secrets: memorySecrets({ [SECRET_NAMES.githubToken]: TOKEN }),
    apiUrl: server.url,
  });
  return { gh, made };
}

describe('GitHub repos for Add a project', () => {
  it('lists the repos you can reach, page by page', async () => {
    const { gh } = await repoServer();
    const repos = await gh.listRepos!();
    expect(repos).toHaveLength(101);
    expect(repos.at(-1)).toMatchObject({
      owner: 'lena',
      name: 'pricing-lab',
      fork: true,
      private: false,
      updatedAt: Date.parse('2026-11-01T10:00:00Z'),
    });
    expect(server!.requests.filter((r) => r.path === '/user/repos')).toHaveLength(2);
  });

  it('gives a clone address offline, and the sign-in only when there is a token', async () => {
    const { gh } = await repoServer();
    expect(await gh.cloneUrl!({ host: 'github', owner: 'acme', name: 'web' })).toBe(
      'https://github.com/acme/web.git',
    );
    expect(await gh.gitAuth!()).toEqual({ username: 'x-access-token', password: TOKEN });
    const none = createGitHubProvider({ secrets: memorySecrets({}) });
    expect(await none.gitAuth!()).toBeNull();
  });

  it('creates an empty repo for you or an organization, and says when the name is taken', async () => {
    const { gh, made } = await repoServer();
    expect(await gh.repoOwners!()).toEqual([
      { login: 'me', kind: 'user' },
      { login: 'acme', kind: 'org' },
    ]);
    expect(await gh.createRepo!({ owner: 'me', name: 'lab', private: true })).toMatchObject({
      owner: 'me',
      name: 'lab',
      cloneUrl: 'https://github.com/me/lab.git',
    });
    await gh.createRepo!({ owner: 'acme', name: 'site', private: false, description: 'Docs' });
    expect(made).toEqual([
      '/user/repos {"name":"lab","private":true,"auto_init":false}',
      '/orgs/acme/repos {"name":"site","private":false,"auto_init":false,"description":"Docs"}',
    ]);
    await expect(gh.createRepo!({ owner: 'acme', name: 'taken', private: true })).rejects.toThrow(
      'acme/taken already exists on GitHub.',
    );
  });

  it('applies one repo setting at a time', async () => {
    const { gh, made } = await repoServer();
    const repo = { host: 'github', owner: 'acme', name: 'web' };
    await gh.applyRepoChange!(repo, { kind: 'description', description: 'Site', topics: ['Astro'] });
    await gh.applyRepoChange!(repo, { kind: 'protectBranch', branch: 'main', approvals: 1 });
    await gh.applyRepoChange!(repo, { kind: 'labels', labels: [{ name: 'bug', color: '#d73a4a' }] });
    expect(made).toEqual([
      'PATCH /repos/acme/web {"description":"Site"}',
      'PUT /repos/acme/web/topics {"names":["astro"]}',
      'PUT /repos/acme/web/branches/main/protection {"required_status_checks":null,"enforce_admins":false,"required_pull_request_reviews":{"required_approving_review_count":1},"restrictions":null,"allow_force_pushes":false,"allow_deletions":false}',
      // bug existed: updated instead.
      'PATCH /repos/acme/web/labels/bug {"name":"bug","color":"d73a4a","description":""}',
    ]);
  });
});
