/**
 * Customizing a project's workflow (R3-6): the editor saves YAML made from a draft, the engine
 * checks it again, and a project whose repo is on this Mac keeps it in `.strukt/workflows/` to
 * commit. Without the repo it stays in the app's database.
 */
import { openDatabase, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import { StruktError, workflowYaml } from '@strukt/shared';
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
import { BUILT_IN_WORKFLOWS, createCore, SHIP_DRAFT_PR_ID, type Core } from '../src';

const ENV = { GIT_CONFIG_NOSYSTEM: '1' };
let base: string;
const open: Database[] = [];

async function repo(name: string): Promise<string> {
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir, env: ENV });
  await git(['config', 'user.name', 'T'], { cwd: dir, env: ENV });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: dir, env: ENV });
  writeFileSync(join(dir, 'README.md'), '# Repo\n');
  await git(['add', '.'], { cwd: dir, env: ENV });
  await git(['commit', '-qm', 'init'], { cwd: dir, env: ENV });
  return dir;
}

function core(inRepo: boolean): Core {
  const database = openDatabase({ file: ':memory:' });
  open.push(database);
  return createCore(database, { projectConfigInRepo: inRepo });
}

/** The app's Ship as draft PR as a draft, the way Customize starts. */
const fromShip = () => {
  const ship = BUILT_IN_WORKFLOWS.find((w) => w.id === SHIP_DRAFT_PR_ID)!;
  return {
    name: ship.name,
    description: ship.description,
    phases: ship.phases.map((p) => ({
      name: p.name,
      instructions: p.instructions,
      requirements: [...p.requirements] as string[],
    })),
  };
};

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-wf-edit-')));
});

afterEach(() => {
  for (const d of open.splice(0)) d.close();
  rmSync(base, { recursive: true, force: true });
});

describe('customizing a project workflow', () => {
  it('saves the copy in the repo when the project keeps its settings there', async () => {
    const c = core(true);
    const dir = await repo('shop');
    const shop = c.projects.create({ repoPath: dir, name: 'shop' });
    const draft = fromShip();
    draft.phases = draft.phases.filter((p) => p.name !== 'Confirm');
    draft.phases[1]!.instructions = 'Keep the public API unchanged.';
    const saved = c.workflows.save({ projectId: shop.id, yaml: workflowYaml(draft) });
    c.settings.set({ key: 'workflow.default', value: saved.id, scope: { scope: 'project', id: shop.id } });

    const file = join(dir, '.strukt', 'workflows', `${saved.id}.yaml`);
    expect(readFileSync(file, 'utf8')).toContain('Keep the public API unchanged.');
    expect(saved.file).toBe(`.strukt/workflows/${saved.id}.yaml`);
    expect(saved.phases.map((p) => p.name)).toEqual(['Scope', 'Build', 'Inspect', 'Open PR', 'Wrap up']);
    const space = c.spaces.create({ projectId: shop.id, title: 'Work', branch: 'w', base: 'main' });
    expect(c.workflows.resolve(c.spaces.get(space.id)).id).toBe(saved.id);
  });

  it('keeps it in the app when the project has no repo config', async () => {
    const c = core(false);
    const dir = await repo('shop');
    const shop = c.projects.create({ repoPath: dir, name: 'shop' });
    const saved = c.workflows.save({ projectId: shop.id, yaml: workflowYaml(fromShip()) });
    expect(existsSync(join(dir, '.strukt', 'workflows', `${saved.id}.yaml`))).toBe(false);
    expect(saved.file).toBeUndefined();
    expect(c.workflows.get({ workflowId: saved.id, projectId: shop.id }).name).toBe('Ship as draft PR');
  });

  it('reads the repo copy first, before anything else has listed it', async () => {
    const dir = await repo('shop');
    // A co-worker committed the project's workflow and its default; this Mac never listed it.
    mkdirSync(join(dir, '.strukt', 'workflows'), { recursive: true });
    writeFileSync(
      join(dir, '.strukt', 'workflows', 'team.yaml'),
      'name: Team\nphases:\n  - name: Implement\n  - name: Review\n    requirements: [review]\n',
    );
    writeFileSync(
      join(dir, '.strukt', 'project.json'),
      JSON.stringify({ strukt: { 'workflow.default': 'team' } }),
    );
    const c = core(true);
    const shop = c.projects.create({ repoPath: dir, name: 'shop' });
    const space = c.spaces.create({ projectId: shop.id, title: 'Work', branch: 'w', base: 'main' });
    expect(c.workflows.resolve(c.spaces.get(space.id)).name).toBe('Team');
    expect(c.workflows.get({ workflowId: 'team', projectId: shop.id }).phases).toHaveLength(2);
  });

  it('rejects an invalid workflow with what is wrong and where', async () => {
    const c = core(true);
    const dir = await repo('shop');
    const shop = c.projects.create({ repoPath: dir, name: 'shop' });
    const bad = fromShip();
    bad.phases[2]!.requirements.push('lint');
    let error: unknown;
    try {
      c.workflows.save({ projectId: shop.id, yaml: workflowYaml(bad) });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(StruktError);
    expect((error as StruktError).message).toBe(
      "The workflow isn't valid. Step 3 (Inspect): Strukt doesn't know the requirement lint. Requirements: local_checks, review, one_commit, explanation, preview, visual_match, pr_evidence, wrap_up_note.",
    );
    const empty = { ...fromShip(), name: '' };
    expect(() => c.workflows.save({ projectId: shop.id, yaml: workflowYaml(empty) })).toThrow(
      'Give the workflow a name.',
    );
    expect(existsSync(join(dir, '.strukt', 'workflows'))).toBe(false);
  });
});
