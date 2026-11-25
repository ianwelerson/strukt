import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createReferenceSync, referenceCopy } from '../src';
import { makeFixture, waitFor, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** A design prototype repo on disk, with one commit. */
async function prototype(fx: Fixture) {
  const dir = path.join(fx.base, 'proto');
  mkdirSync(path.join(dir, 'web'), { recursive: true });
  await fx.run(fx.base, 'init', '-q', '-b', 'main', dir);
  writeFileSync(path.join(dir, 'web', 'pricing.html'), 'v1\n');
  await fx.run(dir, 'add', '.');
  await fx.run(dir, 'commit', '-qm', 'v1');
  const change = async (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
    await fx.run(dir, 'add', '.');
    await fx.run(dir, 'commit', '-qm', `change ${file}`);
  };
  return { dir, change };
}

describe('reference repos', () => {
  it('clones once, copies into each space, holds changes and raises one double-check card', async () => {
    f = await makeFixture();
    const fx = f;
    const { core, spaceId } = fx;
    const proto = await prototype(fx);
    let t = 1_000_000;
    const sent: string[] = [];
    const sync = createReferenceSync({
      database: fx.database,
      references: core.references,
      workflows: core.workflows,
      home: path.join(fx.base, 'strukt-home'),
      send: async (_s, text) => void sent.push(text),
      conversing: () => true,
      now: () => t,
    });
    const ref = core.references.add({
      projectId: fx.projectId,
      kind: 'repo',
      name: 'Design prototype',
      src: proto.dir,
      role: 'source',
      folder: 'web',
    });
    await sync.syncAll();
    const copy = referenceCopy(fx.worktree, ref);
    expect(copy).toBe(`${fx.worktree}.refs/design-prototype`);
    expect(readFileSync(path.join(copy, 'web', 'pricing.html'), 'utf8')).toBe('v1\n');
    expect(sync.copiesFor(core.spaces.get(spaceId))).toEqual([copy]);

    // A change outside the folder doesn't count; one inside is held until it is quiet.
    await proto.change('README.md', 'x\n');
    await sync.syncAll();
    expect(core.references.get(ref.id).state.held ?? null).toBeNull();
    await proto.change('web/pricing.html', 'v2\n');
    t += 60_000;
    await sync.syncAll();
    expect(core.inbox.list({ spaceId })).toEqual([]);
    t += 21 * 60_000;
    await sync.syncAll();
    const card = core.inbox.list({ spaceId }).find((c) => c.title === 'Design prototype changed');
    expect(card).toMatchObject({ kind: 'double_check' });
    expect(card!.body).toBe('Design prototype: 1 file (web/pricing.html).');
    // The copy is only updated when you say so.
    expect(readFileSync(path.join(copy, 'web', 'pricing.html'), 'utf8')).toBe('v1\n');
    core.inbox.answer({ cardId: card!.id, choice: 0 });
    await waitFor(() => sent.length > 0);
    expect(readFileSync(path.join(copy, 'web', 'pricing.html'), 'utf8')).toBe('v2\n');
    expect(sent[0]).toMatch(/references changed: Design prototype \(web\/pricing.html\)/);
  });

  it('only fast-forwards: a rewritten branch is reported and the clone stays', async () => {
    f = await makeFixture();
    const fx = f;
    const proto = await prototype(fx);
    const sync = createReferenceSync({
      database: fx.database,
      references: fx.core.references,
      workflows: fx.core.workflows,
      home: path.join(fx.base, 'strukt-home'),
      send: async () => {},
      conversing: () => false,
    });
    const ref = fx.core.references.add({ projectId: fx.projectId, kind: 'repo', name: 'DS', src: proto.dir });
    await sync.syncAll();
    await fx.run(proto.dir, 'commit', '-q', '--amend', '-m', 'rewritten');
    await sync.syncAll();
    const state = fx.core.references.get(ref.id).state as { error: string; clone: string };
    expect(state.error).toMatch(/main was rewritten\. Strukt only fast-forwards/);
    expect(existsSync(state.clone)).toBe(true);
  });
});
