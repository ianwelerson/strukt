/**
 * A project workflow whose file a pull removed from the repo (ADR 0055): once the repo has
 * settled the workflow is removed too, new spaces follow the app's workflow, spaces on it keep
 * their copy, and a card offers a new workflow made from it.
 */
import { openDatabase, workflows as workflowsTable, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, SHIP_DRAFT_PR_ID, type Core } from '../src';

const ENV = { GIT_CONFIG_NOSYSTEM: '1' };
const SETTLE = 1000;
let base: string;
let t: number;
const open: Database[] = [];
const cores: Core[] = [];

const run = (cwd: string, ...args: string[]) => git(args, { cwd, env: ENV });

async function identity(dir: string) {
  await run(dir, 'config', 'user.name', 'T');
  await run(dir, 'config', 'user.email', 't@example.invalid');
}

/** A shared repo, this Mac's checkout of it and a teammate's. */
async function repos() {
  const origin = join(base, 'origin.git');
  await git(['init', '-q', '--bare', '-b', 'main', origin], { cwd: base, env: ENV });
  const seed = join(base, 'seed');
  mkdirSync(seed);
  await run(seed, 'init', '-q', '-b', 'main');
  await identity(seed);
  writeFileSync(join(seed, 'README.md'), '# Shop\n');
  await run(seed, 'add', '.');
  await run(seed, 'commit', '-qm', 'init');
  await run(seed, 'push', '-q', origin, 'main');
  const mine = join(base, 'shop');
  const mate = join(base, 'mate');
  await git(['clone', '-q', origin, mine], { cwd: base, env: ENV });
  await git(['clone', '-q', origin, mate], { cwd: base, env: ENV });
  await identity(mine);
  await identity(mate);
  return { mine, mate };
}

function core(): { c: Core; database: Database } {
  const database = openDatabase({ file: ':memory:' });
  open.push(database);
  const c = createCore(database, {
    projectConfigInRepo: true,
    workflowRepo: { settleMs: SETTLE, now: () => t },
  });
  cores.push(c);
  return { c, database };
}

const TEAM =
  'name: Team\nphases:\n  - name: Implement\n    instructions: Keep the API.\n  - name: Review\n    requirements: [review]\n';

/** This Mac saves the project's workflow as its default and pushes it; the teammate pulls it. */
async function shared() {
  const { mine, mate } = await repos();
  const { c, database } = core();
  const shop = c.projects.create({ repoPath: mine, name: 'shop' });
  c.settings.set({ key: 'workflow.default', value: SHIP_DRAFT_PR_ID, scope: { scope: 'global' } });
  const team = c.workflows.save({ projectId: shop.id, yaml: TEAM });
  c.settings.set({ key: 'workflow.default', value: team.id, scope: { scope: 'project', id: shop.id } });
  await run(mine, 'add', '.strukt');
  await run(mine, 'commit', '-qm', 'team workflow');
  await run(mine, 'push', '-q', 'origin', 'main');
  await run(mate, 'pull', '-q', 'origin', 'main');
  return { c, database, mine, mate, shop, team };
}

/** The teammate deletes the workflow's file and this Mac pulls it. */
async function deletedUpstream(mine: string, mate: string, id: string) {
  await run(mate, 'rm', '-q', `.strukt/workflows/${id}.yaml`);
  await run(mate, 'commit', '-qm', 'drop the team workflow');
  await run(mate, 'push', '-q', 'origin', 'main');
  await run(mine, 'pull', '-q', 'origin', 'main');
}

const removedEvents = (database: Database) =>
  database.events.list({}).filter((e) => e.type === 'workflow.removed_from_repo');

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-wf-removed-')));
  t = 1_000_000;
});

afterEach(() => {
  // A card's notification goes out after a short pause: send it before the database closes.
  for (const c of cores.splice(0)) c.inbox.flush();
  for (const d of open.splice(0)) d.close();
  rmSync(base, { recursive: true, force: true });
});

describe('a workflow removed from the repo', () => {
  it('is removed once the repo settles, new spaces follow the app’s and a card asks', async () => {
    const { c, database, mine, mate, shop, team } = await shared();
    const running = c.spaces.create({ projectId: shop.id, title: 'On it', branch: 'a', base: 'main' });
    await c.workflows.setForSpace({ spaceId: running.id, workflowId: team.id });

    await deletedUpstream(mine, mate, team.id);
    c.workflows.syncRepos();
    // Seen gone once: not acted on yet.
    expect(c.workflows.list({ projectId: shop.id }).some((w) => w.id === team.id)).toBe(true);
    t += SETTLE;
    c.workflows.syncRepos();

    expect(c.workflows.list({ projectId: shop.id }).some((w) => w.id === team.id)).toBe(false);
    const [event] = removedEvents(database);
    expect(event?.data).toMatchObject({
      projectId: shop.id,
      name: 'Team',
      file: `.strukt/workflows/${team.id}.yaml`,
      wasDefault: true,
    });
    const card = c.inbox.list({}).find((x) => x.subject?.kind === 'workflow_removed');
    expect(card).toMatchObject({ spaceId: null, title: "Team was removed from shop's repo" });
    expect(card?.body).toContain("New spaces now use the app's workflow.");
    expect(card?.options.map((o) => o.label)).toEqual(['Make a new workflow from it', 'Dismiss']);
    const [removed] = c.workflows.removedFromRepo({ projectId: shop.id });
    expect(removed).toMatchObject({ cardId: card!.id, workflowId: team.id, wasDefault: true });
    expect(removed!.workflow.phases.map((p) => p.name)).toEqual(['Implement', 'Review']);

    // New spaces follow the app's workflow, the running one keeps its copy.
    const fresh = c.spaces.create({ projectId: shop.id, title: 'New', branch: 'b', base: 'main' });
    expect(c.workflows.resolve(c.spaces.get(fresh.id)).id).toBe(SHIP_DRAFT_PR_ID);
    const kept = c.workflows.resolve(c.spaces.get(running.id));
    expect(kept.id).toBe(team.id);
    expect(kept.phases.map((p) => p.name)).toEqual(['Implement', 'Review']);
    // The repo's project.json is left as the pull left it.
    expect(readFileSync(join(mine, '.strukt', 'project.json'), 'utf8')).toContain(team.id);
    // Removed once: the next syncs raise nothing more.
    t += SETTLE * 5;
    c.workflows.syncRepos();
    expect(removedEvents(database)).toHaveLength(1);
  });

  it('makes a new workflow from it with a new id and the same steps', async () => {
    const { c, mine, mate, shop, team } = await shared();
    await deletedUpstream(mine, mate, team.id);
    c.workflows.syncRepos();
    t += SETTLE;
    c.workflows.syncRepos();
    const [removed] = c.workflows.removedFromRepo({ projectId: shop.id });

    const made = c.workflows.recreate({ cardId: removed!.cardId });
    expect(made.id).not.toBe(team.id);
    expect(made.id).toMatch(/^wf_/);
    expect(made.phases).toEqual(removed!.workflow.phases);
    expect(made.file).toBe(`.strukt/workflows/${made.id}.yaml`);
    expect(existsSync(join(mine, '.strukt', 'workflows', `${made.id}.yaml`))).toBe(true);
    expect(c.inbox.get(removed!.cardId).state).toBe('answered');
    expect(c.workflows.removedFromRepo({ projectId: shop.id })).toEqual([]);
    expect(() => c.workflows.recreate({ cardId: removed!.cardId })).toThrow(/gone or was dismissed/);
  });

  it('keeps an edited copy when the editor sends one', async () => {
    const { c, mine, mate, shop, team } = await shared();
    await deletedUpstream(mine, mate, team.id);
    c.workflows.syncRepos();
    t += SETTLE;
    c.workflows.syncRepos();
    const [removed] = c.workflows.removedFromRepo({ projectId: shop.id });
    const made = c.workflows.recreate({
      cardId: removed!.cardId,
      yaml: 'name: Team again\nphases:\n  - name: Implement\n',
    });
    expect(made.name).toBe('Team again');
    expect(c.workflows.list({ projectId: shop.id }).map((w) => w.name)).toContain('Team again');
  });

  it('is gone for good once dismissed', async () => {
    const { c, mine, mate, shop, team } = await shared();
    await deletedUpstream(mine, mate, team.id);
    c.workflows.syncRepos();
    t += SETTLE;
    c.workflows.syncRepos();
    const [removed] = c.workflows.removedFromRepo({ projectId: shop.id });
    c.inbox.dismiss({ cardId: removed!.cardId });
    t += SETTLE * 5;
    c.workflows.syncRepos();
    expect(c.workflows.removedFromRepo({ projectId: shop.id })).toEqual([]);
    expect(c.inbox.list({})).toEqual([]);
  });

  it('does nothing when the file comes back before the repo settles', async () => {
    const { c, database, mine, shop, team } = await shared();
    const file = join(mine, '.strukt', 'workflows', `${team.id}.yaml`);
    const yaml = readFileSync(file, 'utf8');
    rmSync(file);
    c.workflows.syncRepos();
    writeFileSync(file, yaml);
    t += SETTLE * 2;
    c.workflows.syncRepos();
    expect(c.workflows.list({ projectId: shop.id }).some((w) => w.id === team.id)).toBe(true);
    expect(removedEvents(database)).toEqual([]);
  });

  it('waits while the repo keeps changing or git is busy', async () => {
    const { c, database, mine, mate, shop, team } = await shared();
    await deletedUpstream(mine, mate, team.id);
    c.workflows.syncRepos();
    // The checkout moved again (another pull): the wait starts over.
    writeFileSync(join(mine, '.strukt', 'notes.md'), 'x\n');
    t += SETTLE;
    c.workflows.syncRepos();
    expect(removedEvents(database)).toEqual([]);
    // A git operation holds the index.
    writeFileSync(join(mine, '.git', 'index.lock'), '');
    t += SETTLE;
    c.workflows.syncRepos();
    expect(removedEvents(database)).toEqual([]);
    rmSync(join(mine, '.git', 'index.lock'));
    c.workflows.syncRepos();
    expect(removedEvents(database)).toHaveLength(1);
    expect(c.workflows.list({ projectId: shop.id }).some((w) => w.id === team.id)).toBe(false);
  });

  it('leaves a workflow Strukt never saw in the repo', async () => {
    const { c, database, mine, mate, shop, team } = await shared();
    database.db.update(workflowsTable).set({ repoFile: null }).run();
    await deletedUpstream(mine, mate, team.id);
    c.workflows.syncRepos();
    t += SETTLE * 2;
    c.workflows.syncRepos();
    expect(c.workflows.list({ projectId: shop.id }).some((w) => w.id === team.id)).toBe(true);
    expect(removedEvents(database)).toEqual([]);
  });

  it('closes the card when the file comes back later (a branch switched back)', async () => {
    const { c, mine, mate, shop, team } = await shared();
    const file = join(mine, '.strukt', 'workflows', `${team.id}.yaml`);
    const yaml = readFileSync(file, 'utf8');
    await deletedUpstream(mine, mate, team.id);
    c.workflows.syncRepos();
    t += SETTLE;
    c.workflows.syncRepos();
    const [removed] = c.workflows.removedFromRepo({ projectId: shop.id });
    mkdirSync(join(mine, '.strukt', 'workflows'), { recursive: true });
    writeFileSync(file, yaml);
    c.workflows.syncRepos();
    expect(c.workflows.list({ projectId: shop.id }).some((w) => w.id === team.id)).toBe(true);
    expect(c.inbox.get(removed!.cardId).state).not.toBe('open');
  });
});
