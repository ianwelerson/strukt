/**
 * The contract every tracker provider must pass, against recorded fixtures or a fake server.
 * A provider is done when this suite passes. No test here may reach a real tracker.
 */
import { describe, expect, it } from 'vitest';
import type { CodeHostProvider, RepoRef } from './code-host';
import { fieldEditsOf, STATUS_TYPES, type TrackerProvider } from './tracker';

export interface TrackerContractSetup {
  provider: TrackerProvider;
  dispose?: () => void | Promise<void>;
}

export interface TrackerContractOptions {
  /** A key that exists in the fixtures and is assigned to you. */
  key: string;
  /** A status id the item can move to (only checked when the provider can set statuses). */
  moveTo?: string;
  /** The same provider with no credentials, to check it fails clearly instead of returning nothing. */
  unauthenticated?: () => TrackerContractSetup | Promise<TrackerContractSetup>;
}

/** What a provider with no credentials must do: refuse with a code the app can explain. */
export async function expectSignInFailure<S extends { dispose?: () => void | Promise<void> }>(
  setup: () => S | Promise<S>,
  call: (s: S) => Promise<unknown>,
): Promise<void> {
  const s = await setup();
  try {
    await expect(call(s)).rejects.toMatchObject({
      code: expect.stringMatching(/^(UNAUTHORIZED|UNAVAILABLE)$/),
      message: expect.stringMatching(/\S/),
    });
  } finally {
    await s.dispose?.();
  }
}

export function describeTrackerContract(
  name: string,
  setup: () => TrackerContractSetup | Promise<TrackerContractSetup>,
  options: TrackerContractOptions,
): void {
  describe(`${name} meets the TrackerProvider contract`, () => {
    async function withProvider(fn: (p: TrackerProvider) => Promise<void>): Promise<void> {
      const s = await setup();
      try {
        await fn(s.provider);
      } finally {
        await s.dispose?.();
      }
    }

    it('says who it is signed in as', () =>
      withProvider(async (p) => {
        expect((await p.whoami()).name).toBeTruthy();
      }));

    it('lists assigned items in the normalized shape', () =>
      withProvider(async (p) => {
        const items = await p.listAssigned();
        expect(items.length).toBeGreaterThan(0);
        for (const item of items) {
          expect(item.ref.provider).toBe(p.id);
          expect(item.ref.key).toBeTruthy();
          expect(item.ref.url).toMatch(/^https:\/\//);
          expect(item.title).toBeTruthy();
          expect(STATUS_TYPES).toContain(item.status.type);
          expect(item.status.id).toBeTruthy();
          expect(item.updatedAt).toBeInstanceOf(Date);
          expect(Array.isArray(item.blockedBy)).toBe(true);
          expect(Array.isArray(item.labels)).toBe(true);
          if (item.estimate !== undefined) expect(typeof item.estimate).toBe('number');
          for (const b of item.blockedBy) expect(b.provider).toBe(p.id);
        }
        expect(items.map((i) => i.ref.key)).toContain(options.key);
      }));

    it('reads its own keys and links back as keys, and nothing else', () =>
      withProvider(async (p) => {
        const [item] = await p.listAssigned();
        expect(p.parseKey(item!.ref.key)).toBe(item!.ref.key);
        expect(p.parseKey(item!.ref.url)).toBe(item!.ref.key);
        expect(p.parseKey(`see ${item!.ref.key} please`)).toBe(item!.ref.key);
        expect(p.parseKey('nothing to see here')).toBeNull();
      }));

    it('gets an item with its description, comments and relations', () =>
      withProvider(async (p) => {
        const detail = await p.getItem(options.key);
        expect(detail.ref.key).toBe(options.key);
        expect(typeof detail.description).toBe('string');
        expect(Array.isArray(detail.children)).toBe(true);
        for (const c of detail.comments) {
          expect(c.body).toBeTypeOf('string');
          expect(c.createdAt).toBeInstanceOf(Date);
          expect(c.author).toBeTruthy();
        }
      }));

    it('says clearly when an item does not exist', () =>
      withProvider(async (p) => {
        await expect(p.getItem('NOPE-999999')).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }));

    it('lists statuses mapped to the normalized types', () =>
      withProvider(async (p) => {
        const item = (await p.listAssigned()).find((i) => i.ref.key === options.key)!;
        const statuses = await p.statuses(item.container);
        expect(statuses.length).toBeGreaterThan(1);
        for (const s of statuses) expect(STATUS_TYPES).toContain(s.type);
        const types = new Set(statuses.map((s) => s.type));
        expect(types.has('started')).toBe(true);
        expect(types.has('done')).toBe(true);
        expect(statuses.map((s) => s.id)).toContain(item.status.id);
      }));

    it('moves a status so that reading the item back shows it', () =>
      withProvider(async (p) => {
        if (!p.capabilities.has('setStatus') || !options.moveTo) return;
        await p.setStatus(options.key, options.moveTo);
        expect((await p.getItem(options.key)).status.id).toBe(options.moveTo);
      }));

    it('adds a comment that reads back', () =>
      withProvider(async (p) => {
        if (!p.capabilities.has('comment')) return;
        await p.comment(options.key, 'A note from the contract suite.');
        const detail = await p.getItem(options.key);
        expect(detail.comments.map((c) => c.body)).toContain('A note from the contract suite.');
      }));

    it('flags only the field changes it can make', () =>
      withProvider(async (p) => {
        for (const edit of fieldEditsOf(p)) {
          if (edit === 'priority') expect(p.setPriority).toBeTypeOf('function');
          if (edit === 'title') expect(p.setTitle).toBeTypeOf('function');
          if (edit === 'assignee') expect(p.assignees && p.setAssignee).toBeTypeOf('function');
        }
        if (p.capabilities.has('setPriority')) expect(fieldEditsOf(p)).toContain('priority');
        if (p.capabilities.has('setTitle')) expect(fieldEditsOf(p)).toContain('title');
        if (p.capabilities.has('setAssignee')) expect(fieldEditsOf(p)).toContain('assignee');
      }));

    it('changes a priority so that reading the item back shows it, and clears it', () =>
      withProvider(async (p) => {
        if (!fieldEditsOf(p).includes('priority')) return;
        await p.setPriority!(options.key, 'high');
        expect((await p.getItem(options.key)).priority?.level).toBe('high');
        await p.setPriority!(options.key, null);
        expect((await p.getItem(options.key)).priority).toBeUndefined();
      }));

    it('renames an item so that reading it back shows the new title', () =>
      withProvider(async (p) => {
        if (!fieldEditsOf(p).includes('title')) return;
        await p.setTitle!(options.key, 'Renamed by the contract suite');
        expect((await p.getItem(options.key)).title).toBe('Renamed by the contract suite');
      }));

    it('lists who can take an item, assigns it and refuses someone unknown', () =>
      withProvider(async (p) => {
        if (!fieldEditsOf(p).includes('assignee')) return;
        const item = (await p.listAssigned()).find((i) => i.ref.key === options.key)!;
        const people = await p.assignees!(item.container);
        expect(people.length).toBeGreaterThan(0);
        for (const u of people) {
          expect(u.id).toBeTruthy();
          expect(u.name).toBeTruthy();
        }
        const other = people.find((u) => !u.me);
        if (other) {
          await p.setAssignee!(options.key, other.id);
          expect((await p.getItem(options.key)).assignee?.id).toBe(other.id);
        }
        const me = people.find((u) => u.me);
        if (me) {
          await p.setAssignee!(options.key, me.id);
          expect((await p.getItem(options.key)).assignee?.id).toBe(me.id);
        }
        await expect(p.setAssignee!(options.key, 'nobody-with-this-id')).rejects.toMatchObject({
          code: expect.stringMatching(/^(NOT_FOUND|INVALID_INPUT)$/),
        });
      }));

    it.runIf(Boolean(options.unauthenticated))('fails clearly without credentials', () =>
      expectSignInFailure(options.unauthenticated!, (s: TrackerContractSetup) => s.provider.whoami()),
    );
  });
}

export interface CodeHostContractSetup {
  provider: CodeHostProvider;
  dispose?: () => void | Promise<void>;
}

export interface CodeHostContractOptions {
  /** Remotes of one repo on this host, in the forms people clone with. */
  remotes: string[];
  repo: Omit<RepoRef, 'host'>;
  /** A branch with a PR in the fixtures. */
  branchWithPr: string;
  /**
   * A branch to open a draft PR from, and its base. Checked when the provider can open PRs
   * (`createPr`): the PR must open as a draft and read back as one.
   */
  draftPr?: { head: string; base: string };
  /** The same provider with no credentials, to check it fails clearly. */
  unauthenticated?: () => CodeHostContractSetup | Promise<CodeHostContractSetup>;
}

export function describeCodeHostContract(
  name: string,
  setup: () => CodeHostContractSetup | Promise<CodeHostContractSetup>,
  options: CodeHostContractOptions,
): void {
  describe(`${name} meets the CodeHostProvider contract`, () => {
    async function withProvider(fn: (p: CodeHostProvider, repo: RepoRef) => Promise<void>): Promise<void> {
      const s = await setup();
      try {
        await fn(s.provider, { host: s.provider.id, ...options.repo });
      } finally {
        await s.dispose?.();
      }
    }

    it('recognizes its own remotes offline, and no one else’s', () =>
      withProvider(async (p, repo) => {
        for (const remote of options.remotes) expect(p.parseRemote(remote)).toEqual(repo);
        expect(p.parseRemote('git@example.invalid:someone/else.git')).toBeNull();
        expect(p.parseRemote('not a url')).toBeNull();
      }));

    it('says who it is signed in as', () =>
      withProvider(async (p) => {
        expect((await p.whoami()).name).toBeTruthy();
      }));

    it('reads repo info', () =>
      withProvider(async (p, repo) => {
        const info = await p.repoInfo(repo);
        expect(info).toMatchObject(repo);
        expect(info.defaultBranch).toBeTruthy();
        expect(info.url).toMatch(/^https:\/\//);
      }));

    it('finds the PR for a branch with its checks and review state, or null', () =>
      withProvider(async (p, repo) => {
        const pr = await p.prForBranch(repo, options.branchWithPr);
        expect(pr).not.toBeNull();
        expect(pr!.head).toBe(options.branchWithPr);
        expect(['open', 'closed', 'merged']).toContain(pr!.state);
        expect(['pending', 'passing', 'failing', 'none']).toContain(pr!.checks.state);
        expect(['approved', 'changes_requested', 'review_required', 'none']).toContain(pr!.review);
        const again = await p.prStatus(repo, pr!.number);
        expect(again.number).toBe(pr!.number);
        expect(await p.prForBranch(repo, 'strukt-contract-no-such-branch')).toBeNull();
      }));

    it('lists review requests', () =>
      withProvider(async (p) => {
        if (!p.capabilities.has('reviewRequests')) return;
        for (const r of await p.listReviewRequests()) {
          expect(r.url).toMatch(/^https:\/\//);
          expect(r.updatedAt).toBeInstanceOf(Date);
          expect(r.repo.host).toBe(p.id);
        }
      }));

    it('reads its own PR links back, and no one else’s', () =>
      withProvider(async (p, repo) => {
        if (!p.parsePrUrl) return;
        const pr = (await p.prForBranch(repo, options.branchWithPr))!;
        expect(p.parsePrUrl(pr.url)).toEqual({ repo, number: pr.number });
        expect(p.parsePrUrl('https://example.invalid/someone/else/pull/1')).toBeNull();
      }));

    it('lists PR comments in the normalized shape', () =>
      withProvider(async (p, repo) => {
        if (!p.capabilities.has('comments') || !p.listPrComments) return;
        const pr = (await p.prForBranch(repo, options.branchWithPr))!;
        for (const c of await p.listPrComments(repo, pr.number)) {
          expect(c.id).toBeTruthy();
          expect(c.body).toBeTypeOf('string');
          expect(typeof c.bot).toBe('boolean');
          expect(c.createdAt).toBeInstanceOf(Date);
          if (c.side) expect(['old', 'new']).toContain(c.side);
        }
      }));

    it.runIf(Boolean(options.draftPr))('opens a PR as a draft, never ready for review', () =>
      withProvider(async (p, repo) => {
        if (!p.capabilities.has('createPr') || !p.createDraftPr) return;
        const { head, base } = options.draftPr!;
        const made = await p.createDraftPr(repo, {
          head,
          base,
          title: 'Contract check',
          body: 'From the suite.',
        });
        expect(made).toMatchObject({ draft: true, state: 'open', head });
        expect(made.url).toMatch(/^https:\/\//);
        const again = await p.prStatus(repo, made.number);
        expect(again).toMatchObject({ number: made.number, draft: true });
      }),
    );

    it.runIf(Boolean(options.unauthenticated))('fails clearly without credentials', () =>
      expectSignInFailure(options.unauthenticated!, (s: CodeHostContractSetup) => s.provider.whoami()),
    );
  });
}
