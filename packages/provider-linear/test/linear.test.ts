import { memorySecrets, SECRET_NAMES } from '@strukt/providers';
import { describeTrackerContract } from '@strukt/providers/contract';
import { scriptedAnswers, startFakeServer } from '@strukt/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { createLinearProvider, QUERIES } from '../src';
import { API_KEY, startFakeLinear, type FakeLinear } from './fake-linear';

let server: FakeLinear | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function linear(key: string | null = API_KEY, pageSize = 100, opts: { ignoreMoves?: boolean } = {}) {
  server = await startFakeLinear(opts);
  return createLinearProvider({
    secrets: memorySecrets(key ? { [SECRET_NAMES.linearApiKey]: key } : {}),
    apiUrl: `${server.url}/graphql`,
    pageSize,
  });
}

describeTrackerContract(
  'Linear',
  async () => {
    const s = await startFakeLinear();
    return {
      provider: createLinearProvider({
        secrets: memorySecrets({ [SECRET_NAMES.linearApiKey]: API_KEY }),
        apiUrl: `${s.url}/graphql`,
      }),
      dispose: () => s.close(),
    };
  },
  {
    key: 'HBR-12',
    moveTo: 's-review',
    unauthenticated: async () => {
      const s = await startFakeLinear();
      return {
        provider: createLinearProvider({ secrets: memorySecrets({}), apiUrl: `${s.url}/graphql` }),
        dispose: () => s.close(),
      };
    },
  },
);

describe('Linear provider', () => {
  it('lists mentions and assignments for the people inbox, newest first, and nothing else', async () => {
    const provider = await linear();
    const since = Date.parse('2026-12-01T00:00:00.000Z');
    const mentions = await provider.mentions!(since);
    expect(mentions).toEqual([
      {
        id: 'n2',
        author: 'Linear',
        text: 'Assigned on HBR-14 Rate limits',
        url: 'https://linear.app/t/issue/HBR-14',
        at: Date.parse('2026-12-01T10:00:00.000Z'),
      },
      {
        id: 'n1',
        author: 'Maya',
        text: 'Mentioned on HBR-12 Yearly price: Can you check this?',
        url: 'https://linear.app/t/issue/HBR-12#comment-1',
        at: Date.parse('2026-12-01T09:00:00.000Z'),
      },
    ]);
    expect(server!.operations).toContain('Mentions');
  });

  it('lists assigned issues across pages with status, priority, estimate, parent and blockers', async () => {
    const p = await linear(API_KEY, 2);
    const items = await p.listAssigned();
    expect(server!.operations).toEqual(['AssignedIssues', 'AssignedIssues']);
    expect(items.map((i) => i.ref.key)).toEqual(['HBR-12', 'HBR-14', 'HBR-15']);
    const csv = items[1]!;
    expect(csv).toEqual({
      ref: {
        provider: 'linear',
        key: 'HBR-14',
        url: 'https://linear.app/harbor/issue/HBR-14/waitlist-export-as-csv',
        title: 'Waitlist export as CSV',
      },
      title: 'Waitlist export as CSV',
      status: { id: 's-todo', name: 'Todo', type: 'todo' },
      priority: { level: 'urgent', name: 'Urgent' },
      estimate: 5,
      parent: {
        provider: 'linear',
        key: 'HBR-10',
        url: 'https://linear.app/harbor/issue/HBR-10/waitlist',
        title: 'Waitlist',
      },
      blockedBy: [
        {
          provider: 'linear',
          key: 'HBR-12',
          url: 'https://linear.app/harbor/issue/HBR-12/rate-limit-the-export-endpoint',
          title: 'Rate limit the export endpoint',
        },
      ],
      labels: [],
      container: 'team-hbr',
      updatedAt: new Date('2026-11-04T10:00:00.000Z'),
    });
    expect(items[0]!.estimate).toBe(3);
    expect(items[0]!.priority).toEqual({ level: 'high', name: 'High' });
    expect(items[2]).not.toHaveProperty('estimate');
    // Linear's "No priority" (0) is no priority at all.
    expect(items[2]).not.toHaveProperty('priority');
    expect(items[2]!.status.type).toBe('backlog');
  });

  it('asks only for the fields the board needs, with finished issues kept for a while', async () => {
    const p = await linear();
    await p.listAssigned({ updatedSince: new Date('2026-11-01T00:00:00Z') });
    const body = server!.requests[0]!.body as { query: string; variables: Record<string, unknown> };
    expect(body.query).toBe(QUERIES.AssignedIssues);
    expect(body.variables).toMatchObject({
      first: 100,
      after: null,
      updatedSince: '2026-11-01T00:00:00.000Z',
    });
    expect(String(body.variables.doneSince)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(body.query).not.toMatch(/description|comments/);
  });

  it('reads an issue with its description, comments and children', async () => {
    const p = await linear();
    const epic = await p.getItem('HBR-10');
    expect(epic.children.map((c) => c.key)).toEqual(['HBR-14']);
    const item = await p.getItem('HBR-12');
    expect(item.description).toBe('Limit exports to 10 per minute per workspace.');
    expect(item.comments).toEqual([
      {
        id: 'c-1',
        author: 'Lead',
        body: 'Use the shared limiter.',
        createdAt: new Date('2026-11-03T10:00:00.000Z'),
      },
    ]);
  });

  it('lists teams with their labels and files a new issue in one', async () => {
    const p = await linear();
    expect(p.capabilities.has('createItem')).toBe(true);
    const teams = await p.containers!();
    const hbr = teams.find((t) => t.key === 'HBR')!;
    expect(hbr).toMatchObject({ id: 'team-hbr', name: 'Team HBR' });
    expect(hbr.labels).toContain('api');
    const created = await p.createItem!({
      container: 'team-hbr',
      title: 'Price rounds down',
      description: 'In `src/price.ts`',
      labels: ['API', 'no such label'],
    });
    expect(created).toMatchObject({ provider: 'linear', key: expect.stringMatching(/^HBR-\d+$/) });
    const issue = server!.state.issues.find((i) => i.identifier === created.key)!;
    // Labels go by name, any case; unknown ones are left out.
    expect(issue).toMatchObject({
      title: 'Price rounds down',
      labels: ['api'],
      description: 'In `src/price.ts`',
    });
    await expect(
      p.createItem!({ container: 'nope', title: 't', description: '', labels: [] }),
    ).rejects.toThrow(/Pick the Linear team/);
  });

  it('maps In Review onto the review type and keeps the team order', async () => {
    const p = await linear();
    expect((await p.statuses('team-hbr')).map((s) => `${s.name}:${s.type}`)).toEqual([
      'Backlog:backlog',
      'Todo:todo',
      'In Progress:started',
      'In Review:review',
      'Done:done',
      'Canceled:canceled',
    ]);
  });

  it('sends the key as is, never as a Bearer token, and asks to connect without one', async () => {
    const p = await linear();
    await p.whoami();
    expect(server!.requests[0]!.headers.authorization).toBe(API_KEY);
    await server!.close();
    const none = await linear(null);
    await expect(none.listAssigned()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: expect.stringContaining('Settings › Connections'),
    });
    expect(server!.requests).toHaveLength(0);
    await server!.close();
    const wrong = await linear('lin_api_wrong');
    await expect(wrong.whoami()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('reads keys from text and Linear links', async () => {
    const p = await linear();
    expect(p.parseKey('https://linear.app/harbor/issue/hbr-12/rate-limit')).toBe('HBR-12');
    expect(p.parseKey('Fixes HBR-14.')).toBe('HBR-14');
    expect(p.parseKey('https://example.invalid/page')).toBeNull();
  });
});

describe('priorities', () => {
  it('maps Linear’s numbers to levels and keeps its own label', async () => {
    const { priorityOf } = await import('../src/provider');
    expect(priorityOf({ priority: 1, priorityLabel: 'Urgent' })).toEqual({ level: 'urgent', name: 'Urgent' });
    expect(priorityOf({ priority: 3, priorityLabel: null })).toEqual({ level: 'medium', name: 'Medium' });
    expect(priorityOf({ priority: 0, priorityLabel: 'No priority' })).toBeUndefined();
    expect(priorityOf({ priority: null })).toBeUndefined();
    expect(priorityOf({ priority: 9 })).toBeUndefined();
  });
});

describe('comments and projects', () => {
  it('reads the issue’s project, adds a comment and takes it back by its id', async () => {
    const p = await linear();
    const before = await p.getItem('HBR-12');
    expect(before.project).toEqual({ id: 'proj-launch', name: 'Public launch' });
    expect((await p.getItem('HBR-14')).project).toBeUndefined();
    await p.comment('HBR-12', 'Strukt release check');
    const added = (await p.getItem('HBR-12')).comments.find((c) => c.body === 'Strukt release check');
    expect(added?.id).toBeTruthy();
    await p.deleteComment!('HBR-12', added!.id);
    expect((await p.getItem('HBR-12')).comments).toEqual(before.comments);
    expect(server!.operations).toContain('DeleteComment');
  });
});

describe('errors, expiry and reconnecting', () => {
  let other: Awaited<ReturnType<typeof startFakeServer>> | undefined;
  afterEach(async () => {
    await other?.close();
    other = undefined;
  });
  /** A Linear that answers every request the same way. */
  async function answering(answer: { status?: number; body: unknown }) {
    other = await startFakeServer(() => answer);
    return createLinearProvider({
      secrets: memorySecrets({ [SECRET_NAMES.linearApiKey]: API_KEY }),
      apiUrl: `${other.url}/graphql`,
    });
  }
  const said = (p: Promise<unknown>) =>
    p.then(
      () => 'no error',
      (e: unknown) => `${(e as { code?: string }).code}: ${(e as Error).message}`,
    );

  it('says what happened and the fix for GraphQL errors, limits and outages', async () => {
    const limited = await answering({
      body: { errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] },
    });
    expect(await said(limited.whoami())).toBe(
      'UNAVAILABLE: Linear’s rate limit is used up for now. Strukt tries again in a few minutes.',
    );
    await other!.close();
    const forbidden = await answering({
      body: {
        errors: [
          { message: 'You do not have permission to update this issue.', extensions: { code: 'FORBIDDEN' } },
        ],
      },
    });
    expect(await said(forbidden.setStatus('HBR-12', 's-done'))).toBe(
      'UNAUTHORIZED: Linear refused: You do not have permission to update this issue. Your key or sign-in can’t do this. Connect one with access to that team in Settings › Connections. Nothing was changed.',
    );
    await other!.close();
    const down = await answering({ status: 503, body: {} });
    expect(await said(down.listAssigned())).toBe(
      'UNAVAILABLE: Linear is having trouble (it answered 503). Try again in a few minutes.',
    );
    await other!.close();
    const busy = await answering({ status: 429, body: {} });
    expect(await said(busy.whoami())).toBe(
      'UNAVAILABLE: Linear is asking Strukt to slow down. It tries again in a few minutes.',
    );
    const offline = createLinearProvider({
      secrets: memorySecrets({ [SECRET_NAMES.linearApiKey]: API_KEY }),
      apiUrl: 'http://127.0.0.1:9/graphql',
    });
    expect(await said(offline.whoami())).toBe("UNAVAILABLE: Can't reach Linear. Check your connection.");
  });

  it('reads GraphQL errors Linear sends with HTTP 400: a used-up limit and a revoked key', async () => {
    const limited = await answering({
      status: 400,
      body: { errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] },
    });
    expect(await said(limited.whoami())).toBe(
      'UNAVAILABLE: Linear’s rate limit is used up for now. Strukt tries again in a few minutes.',
    );
    await other!.close();
    const revoked = await answering({
      status: 400,
      body: {
        errors: [
          {
            message: 'Authentication required, not authenticated',
            extensions: { code: 'AUTHENTICATION_ERROR' },
          },
        ],
      },
    });
    expect(await said(revoked.listAssigned())).toBe(
      'UNAUTHORIZED: Linear didn’t accept the API key. Connect it again.',
    );
    await other!.close();
    // A 400 without GraphQL errors keeps the plain reading.
    const odd = await answering({ status: 400, body: { message: 'Bad request' } });
    expect(await said(odd.whoami())).toBe('UNAVAILABLE: Linear answered 400: Bad request.');
  });

  it('asks a read again after a passing 503, never a change', async () => {
    const script = scriptedAnswers({
      'POST /graphql': [
        { status: 503, raw: '<html>Service Unavailable</html>', contentType: 'text/html' },
        { body: { data: { viewer: { id: 'u1', name: 'Sam', email: 'sam@example.com' } } } },
      ],
    });
    other = await startFakeServer(script);
    const p = createLinearProvider({
      secrets: memorySecrets({ [SECRET_NAMES.linearApiKey]: API_KEY }),
      apiUrl: `${other.url}/graphql`,
    });
    expect((await p.whoami()).name).toBe('sam@example.com');
    expect(script.served('POST /graphql')).toBe(2);
    await other.close();
    const down = scriptedAnswers({ 'POST /graphql': [{ status: 503 }] });
    other = await startFakeServer(down);
    const q = createLinearProvider({
      secrets: memorySecrets({ [SECRET_NAMES.linearApiKey]: API_KEY }),
      apiUrl: `${other.url}/graphql`,
    });
    expect(await said(q.comment('HBR-12', 'hi'))).toMatch(/answered 503/);
    expect(down.served('POST /graphql')).toBe(1);
  });

  it('refuses a revoked key, then works with a new one and no restart', async () => {
    server = await startFakeLinear();
    const kept = new Map<string, string>([[SECRET_NAMES.linearApiKey, 'lin_api_revoked']]);
    const p = createLinearProvider({
      secrets: { get: async (n) => kept.get(n) },
      apiUrl: `${server.url}/graphql`,
    });
    expect(await said(p.whoami())).toBe('UNAUTHORIZED: Linear didn’t accept the API key. Connect it again.');
    kept.delete(SECRET_NAMES.linearApiKey);
    expect(await said(p.whoami())).toMatch(/^UNAUTHORIZED: Linear isn’t connected/);
    kept.set(SECRET_NAMES.linearApiKey, API_KEY);
    expect((await p.whoami()).name).toBeTruthy();
  });
});

describe('Linear field changes (issueUpdate)', () => {
  const said = (p: Promise<unknown>) =>
    p.then(
      () => 'no error',
      (e: unknown) => `${(e as { code?: string }).code}: ${(e as Error).message}`,
    );
  it('changes priority, title and assignee with one issueUpdate each, and reads them back', async () => {
    const p = await linear();
    expect([...p.capabilities]).toEqual(expect.arrayContaining(['setPriority', 'setTitle', 'setAssignee']));
    await p.setPriority!('HBR-15', 'urgent');
    expect((await p.getItem('HBR-15')).priority).toEqual({ level: 'urgent', name: 'Urgent' });
    await p.setTitle!('HBR-15', 'Show the export size');
    expect((await p.getItem('HBR-15')).title).toBe('Show the export size');
    const people = await p.assignees!('team-hbr');
    // You first, and someone who left the team isn't offered.
    expect(people.map((u) => u.name)).toEqual(['Dev Example', 'Sam Rivera']);
    expect(people[0]).toMatchObject({ id: 'usr-1', me: true });
    await p.setAssignee!('HBR-15', 'usr-2');
    expect((await p.getItem('HBR-15')).assignee).toMatchObject({ id: 'usr-2', name: 'Sam Rivera' });
    await p.setAssignee!('HBR-15', null);
    expect((await p.getItem('HBR-15')).assignee).toBeNull();
    expect(server!.operations.filter((o) => o === 'UpdateIssue')).toHaveLength(4);
  });

  it('says plainly when the key may not change the issue, and nothing changes', async () => {
    server = await startFakeLinear({ refuseUpdates: true });
    const p = createLinearProvider({
      secrets: memorySecrets({ [SECRET_NAMES.linearApiKey]: API_KEY }),
      apiUrl: `${server.url}/graphql`,
    });
    const before = (await p.getItem('HBR-12')).priority;
    expect(await said(p.setPriority!('HBR-12', 'low'))).toMatch(
      /^UNAUTHORIZED: Linear refused: You do not have permission to update this issue\. .*Nothing was changed\.$/,
    );
    expect((await p.getItem('HBR-12')).priority).toEqual(before);
  });

  it('refuses someone unknown by name', async () => {
    const p = await linear();
    expect(await said(p.setAssignee!('HBR-12', 'usr-404'))).toMatch(
      /^NOT_FOUND: Linear: Entity not found: User/,
    );
    expect((await p.getItem('HBR-12')).assignee).toMatchObject({ id: 'usr-1', me: true });
  });
});
