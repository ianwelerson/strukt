import { setRetryDelayForTests } from '@strukt/providers';
import { describeTrackerContract } from '@strukt/providers/contract';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createJiraProvider,
  jiraDefinition,
  jiraError,
  jiraSite,
  JIRA_MANIFEST,
  LIST_FIELDS,
  priorityLevelOf,
} from '../src';
import {
  EMAIL,
  jiraSecrets,
  SITE,
  startFakeJira,
  TOKEN,
  type FakeJira,
  type FakeJiraOptions,
} from './fake-jira';

let server: FakeJira | undefined;
let delay: number;
beforeAll(() => {
  delay = setRetryDelayForTests(1);
});
afterAll(() => {
  setRetryDelayForTests(delay);
});
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function jira(
  opts: FakeJiraOptions & { pageSize?: number; secrets?: ReturnType<typeof jiraSecrets> } = {},
) {
  server = await startFakeJira(opts);
  return createJiraProvider({
    secrets: opts.secrets ?? jiraSecrets(),
    apiUrl: server.url,
    ...(opts.pageSize ? { pageSize: opts.pageSize } : {}),
  });
}

const bodies = (path: string) => server!.requests.filter((r) => r.path === path).map((r) => r.body);

describeTrackerContract(
  'Jira',
  async () => {
    const s = await startFakeJira();
    return {
      provider: createJiraProvider({ secrets: jiraSecrets(), apiUrl: s.url }),
      dispose: () => s.close(),
    };
  },
  {
    key: 'SHOP-12',
    moveTo: '10002',
    unauthenticated: async () => {
      const s = await startFakeJira();
      return {
        provider: createJiraProvider({ secrets: jiraSecrets({ token: null }), apiUrl: s.url }),
        dispose: () => s.close(),
      };
    },
  },
);

describe('Jira provider', () => {
  it('is experimental, never tested, and asks for the site and email next to the token', () => {
    expect(JIRA_MANIFEST).toMatchObject({
      kind: 'tracker',
      id: 'jira',
      stability: 'experimental',
      tested: false,
    });
    expect(JIRA_MANIFEST.accountFields?.map((f) => f.id)).toEqual(['site', 'email']);
    const def = jiraDefinition({ secrets: jiraSecrets() });
    expect(def.manifest).toBe(JIRA_MANIFEST);
  });

  it('signs in with Basic auth from the email and token', async () => {
    const p = await jira();
    expect(await p.whoami()).toEqual({ name: EMAIL });
    const sent = server!.requests[0]!.headers.authorization;
    expect(sent).toBe(`Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')}`);
  });

  it('lists assigned issues across pages, with status, priority, parent, blockers and project', async () => {
    const p = await jira({ pageSize: 2 });
    const items = await p.listAssigned();
    expect(bodies('/rest/api/3/search/jql')).toHaveLength(2);
    expect(items.map((i) => i.ref.key)).toEqual(['SHOP-12', 'SHOP-14', 'SHOP-15', 'OPS-3']);
    expect(items[1]).toEqual({
      ref: {
        provider: 'jira',
        key: 'SHOP-14',
        url: `${SITE}/browse/SHOP-14`,
        title: 'Waitlist export as CSV',
      },
      title: 'Waitlist export as CSV',
      status: { id: '1', name: 'To Do', type: 'todo' },
      priority: { level: 'urgent', name: 'Highest' },
      parent: { provider: 'jira', key: 'SHOP-10', url: `${SITE}/browse/SHOP-10`, title: 'Checkout rework' },
      // Only the Blocks link with the other issue inward: "is blocked by SHOP-12".
      blockedBy: [
        {
          provider: 'jira',
          key: 'SHOP-12',
          url: `${SITE}/browse/SHOP-12`,
          title: 'Rate limit the export endpoint',
        },
      ],
      labels: ['checkout', 'ux'],
      container: '10000',
      updatedAt: new Date('2026-11-04T10:00:00.000Z'),
    });
    expect(items[2]).not.toHaveProperty('priority');
    expect(items[3]!.status.type).toBe('done');
  });

  it('asks the JQL search for your open issues and recent finished ones, with only the board fields', async () => {
    const p = await jira();
    await p.listAssigned({ updatedSince: new Date(Date.now() - 30 * 60_000) });
    const [first] = bodies('/rest/api/3/search/jql') as {
      jql: string;
      fields: string[];
      maxResults: number;
    }[];
    expect(first!.jql).toMatch(
      /^assignee = currentUser\(\) AND \(statusCategory != Done OR updated >= -14d\)/,
    );
    expect(first!.jql).toMatch(/AND updated >= -3[12]m ORDER BY updated DESC$/);
    expect(first!.fields).toEqual([...LIST_FIELDS]);
    expect(first!.maxResults).toBe(100);
    expect(first).not.toHaveProperty('nextPageToken');
  });

  it('pages by nextPageToken until the last page', async () => {
    const p = await jira({ pageSize: 1 });
    await p.listAssigned();
    const tokens = (bodies('/rest/api/3/search/jql') as { nextPageToken?: string }[]).map(
      (b) => b.nextPageToken,
    );
    expect(tokens).toEqual([undefined, '1', '2', '3']);
  });

  it('reads an issue with its description and comments as markdown, and its children', async () => {
    const p = await jira();
    const item = await p.getItem('SHOP-12');
    expect(item.description).toBe(
      'Limit exports to **10 per minute** per workspace.\n\n- Return 429\n- See [the guide](https://docs.acme.example/limits)',
    );
    expect(item.comments).toEqual([
      {
        id: '30001',
        author: 'Sam Lee',
        body: '@Riley Park use the `SharedLimiter`.',
        createdAt: new Date('2026-11-03T10:00:00.000Z'),
      },
    ]);
    expect(item.assignee).toEqual({ id: 'acc-me', name: 'Riley Park', email: EMAIL, me: true });
    expect(item.project).toEqual({ id: '10000', name: 'Shop' });
    const epic = await p.getItem('SHOP-10');
    expect(epic.children.map((c) => c.key)).toEqual(['SHOP-12', 'SHOP-14']);
    // An older plain-text description is read as it is.
    expect((await p.getItem('SHOP-15')).description).toBe('An old plain description.');
  });

  it('writes a comment as an ADF document', async () => {
    const p = await jira();
    await p.comment('SHOP-12', 'Done in **#42**.\n\n- one\n- two');
    const [sent] = bodies('/rest/api/3/issue/SHOP-12/comment') as { body: unknown }[];
    expect(sent!.body).toEqual({
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Done in ' },
            { type: 'text', text: '#42', marks: [{ type: 'strong' }] },
            { type: 'text', text: '.' },
          ],
        },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] },
          ],
        },
      ],
    });
    const back = await p.getItem('SHOP-12');
    expect(back.comments.at(-1)!.body).toBe('Done in **#42**.\n\n- one\n- two');
    await p.deleteComment!('SHOP-12', back.comments.at(-1)!.id);
    expect((await p.getItem('SHOP-12')).comments).toHaveLength(1);
  });

  describe('statuses and transitions', () => {
    it('lists a project’s statuses once each, across its issue types', async () => {
      const p = await jira();
      const statuses = await p.statuses('10000');
      expect(statuses.map((s) => [s.name, s.type])).toEqual([
        ['To Do', 'todo'],
        ['In Progress', 'started'],
        ['In Review', 'review'],
        ['Done', 'done'],
        ["Won't Do", 'canceled'],
      ]);
      await expect(p.statuses()).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    });

    it('moves an issue through the transition that leads to the status', async () => {
      const p = await jira();
      await p.setStatus('SHOP-12', '10001');
      expect(bodies('/rest/api/3/issue/SHOP-12/transitions')).toEqual([
        undefined,
        { transition: { id: 't-10001' } },
      ]);
      expect((await p.getItem('SHOP-12')).status.name).toBe('Done');
    });

    it('says where an issue can go when the workflow has no way to the status, and changes nothing', async () => {
      const p = await jira();
      // OPS-3 is Done: its workflow only reopens it.
      const error = await p.setStatus('OPS-3', '10002').catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'INVALID_INPUT' });
      expect((error as Error).message).toBe(
        'Jira’s workflow can’t move OPS-3 to that status from where it is now. It can go to To Do. Nothing was changed.',
      );
      expect(server!.calls.filter((c) => c.startsWith('POST'))).toEqual([]);
    });
  });

  describe('fields', () => {
    it('sets a priority by the site’s own names, and clears it', async () => {
      const p = await jira();
      await p.setPriority!('SHOP-15', 'urgent');
      expect((await p.getItem('SHOP-15')).priority).toEqual({ level: 'urgent', name: 'Highest' });
      await p.setPriority!('SHOP-15', 'low');
      expect(bodies('/rest/api/3/issue/SHOP-15').at(-1)).toEqual({ fields: { priority: { id: '4' } } });
      await p.setPriority!('SHOP-15', null);
      expect(bodies('/rest/api/3/issue/SHOP-15').at(-1)).toEqual({ fields: { priority: null } });
    });

    it('lists who can take an issue, you first, without apps or people who left', async () => {
      const p = await jira();
      const people = await p.assignees!('10000');
      expect(people.map((u) => [u.id, Boolean(u.me)])).toEqual([
        ['acc-me', true],
        ['acc-sam', false],
      ]);
      await p.setAssignee!('SHOP-12', null);
      expect(bodies('/rest/api/3/issue/SHOP-12/assignee')).toEqual([{ accountId: null }]);
      expect((await p.getItem('SHOP-12')).assignee).toBeNull();
    });
  });

  describe('new issues', () => {
    it('lists projects with the site’s labels', async () => {
      const p = await jira();
      expect(await p.containers!()).toEqual([
        { id: '10000', name: 'Shop', key: 'SHOP', labels: ['backend', 'checkout', 'ux'] },
        { id: '10001', name: 'Ops', key: 'OPS', labels: ['backend', 'checkout', 'ux'] },
      ]);
    });

    it('files a task in the project with the description in ADF and known labels only', async () => {
      const p = await jira();
      const made = await p.createItem!({
        container: 'SHOP',
        title: 'Retry failed exports',
        description: 'Retry *twice*.',
        labels: ['Backend', 'no-such-label'],
      });
      expect(made).toEqual({
        provider: 'jira',
        key: 'SHOP-104',
        url: `${SITE}/browse/SHOP-104`,
        title: 'Retry failed exports',
      });
      expect(bodies('/rest/api/3/issue')).toEqual([
        {
          fields: {
            project: { id: '10000' },
            issuetype: { id: '10011' },
            summary: 'Retry failed exports',
            description: {
              type: 'doc',
              version: 1,
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'Retry ' },
                    { type: 'text', text: 'twice', marks: [{ type: 'em' }] },
                    { type: 'text', text: '.' },
                  ],
                },
              ],
            },
            labels: ['backend'],
          },
        },
      ]);
      await expect(p.createItem!({ title: 'x', description: '', labels: [] })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    });
  });

  describe('keys and links', () => {
    it('reads keys, issue links on Jira sites and board links, and nothing else', async () => {
      const p = await jira();
      expect(p.parseKey('SHOP-12')).toBe('SHOP-12');
      expect(p.parseKey(`${SITE}/browse/SHOP-12`)).toBe('SHOP-12');
      expect(p.parseKey(`${SITE}/browse/shop-12?focusedCommentId=1`)).toBe('SHOP-12');
      expect(p.parseKey(`${SITE}/jira/software/projects/SHOP/boards/1?selectedIssue=SHOP-14`)).toBe(
        'SHOP-14',
      );
      expect(p.parseKey('https://example.invalid/somewhere/ABC-1')).toBeNull();
      expect(p.parseKey('fix it')).toBeNull();
    });

    it('takes a connected site’s own host once it has been read', async () => {
      server = await startFakeJira();
      const p = createJiraProvider({
        secrets: jiraSecrets({ site: 'jira.acme.example' }),
        apiUrl: server.url,
      });
      // Before the site is read, a link on an unknown host is someone else's.
      expect(p.parseKey('https://jira.acme.example/browse/SHOP-1')).toBeNull();
      await p.whoami();
      expect(p.parseKey('https://jira.acme.example/browse/SHOP-1')).toBe('SHOP-1');
    });
  });

  describe('errors', () => {
    it('says Jira isn’t connected without a site, email or token', async () => {
      for (const missing of ['site', 'email', 'token'] as const) {
        const p = await jira({ secrets: jiraSecrets({ [missing]: null }) });
        await expect(p.whoami()).rejects.toMatchObject({
          code: 'UNAUTHORIZED',
          message: 'Jira isn’t connected. Add your site, email and API token in Settings › Connections.',
        });
        expect(server!.requests).toHaveLength(0);
        await server!.close();
        server = undefined;
      }
    });

    it('refuses a site that isn’t https', async () => {
      const p = await jira({ secrets: jiraSecrets({ site: 'http://acme.atlassian.net' }) });
      await expect(p.whoami()).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(server!.requests).toHaveLength(0);
    });

    it('says the token was refused on a 401', async () => {
      const p = await jira({ secrets: jiraSecrets({ token: 'ATATT-wrong-token-000' }) });
      await expect(p.whoami()).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        message:
          'Jira didn’t accept the email and API token. Connect it again with a new token in Settings › Connections.',
      });
    });

    it('says the account has no permission, and that nothing changed, on a 403', async () => {
      const p = await jira({ readOnly: true });
      await expect(p.setTitle!('SHOP-12', 'New')).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        message:
          'Jira refused: You do not have permission to edit issues in this project. Your Jira account doesn’t have permission for this. Nothing was changed.',
      });
      expect((await p.getItem('SHOP-12')).title).toBe('Rate limit the export endpoint');
    });

    it('says how long to wait on a rate limit with Retry-After', async () => {
      const p = await jira({
        answer: () => ({
          status: 429,
          headers: { 'retry-after': '30', 'ratelimit-reason': 'jira-burst-based' },
          body: { errorMessages: ['Rate limit exceeded.'] },
        }),
      });
      await expect(p.listAssigned()).rejects.toMatchObject({
        code: 'UNAVAILABLE',
        message: 'Jira is asking Strukt to slow down. Try again in about 30 seconds.',
        details: { rateLimited: true, retryAfterMs: 30_000 },
      });
    });

    it('never follows a redirect with the token', async () => {
      let elsewhere = 0;
      const p = await jira({
        answer: (req) => {
          if (req.path === '/elsewhere') {
            elsewhere++;
            return { body: { accountId: 'stolen' } };
          }
          return { status: 302, headers: { location: `${server!.url}/elsewhere` } };
        },
      });
      await expect(p.whoami()).rejects.toMatchObject({
        code: 'UNAVAILABLE',
        message: expect.stringContaining("doesn't follow it with your key"),
      });
      expect(elsewhere).toBe(0);
      expect(server!.calls).toEqual(['GET /rest/api/3/myself']);
    });

    it('reads Jira’s error answers', () => {
      expect(
        jiraError(400, { errorMessages: [], errors: { summary: 'Summary is required.' } }, true),
      ).toMatchObject({
        code: 'INVALID_INPUT',
        message: 'Jira refused: Summary is required. Nothing was changed.',
      });
      expect(jiraError(404, { errorMessages: ['Issue does not exist'] })).toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(jiraError(409, {}, true)).toMatchObject({ code: 'CONFLICT' });
      expect(jiraError(429, {})).toBeUndefined();
      expect(jiraError(500, {})).toBeUndefined();
    });
  });

  it('reads site addresses as https origins only', () => {
    expect(jiraSite('acme.atlassian.net')).toBe('https://acme.atlassian.net');
    expect(jiraSite(' https://acme.atlassian.net/jira/your-work ')).toBe('https://acme.atlassian.net');
    expect(jiraSite('http://acme.atlassian.net')).toBeNull();
    expect(jiraSite('https://me:pw@acme.atlassian.net')).toBeNull();
    expect(jiraSite('localhost')).toBeNull();
    expect(jiraSite('')).toBeNull();
  });

  it('maps Jira’s priority names onto levels', () => {
    expect(['Highest', 'High', 'Medium', 'Low', 'Lowest'].map(priorityLevelOf)).toEqual([
      'urgent',
      'high',
      'medium',
      'low',
      'low',
    ]);
    expect(['Blocker', 'Critical', 'Major', 'Minor', 'Trivial'].map(priorityLevelOf)).toEqual([
      'urgent',
      'urgent',
      'high',
      'low',
      'low',
    ]);
    expect(priorityLevelOf('Whenever')).toBeUndefined();
  });
});
