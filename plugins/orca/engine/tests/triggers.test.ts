// Briefs that add themselves: a schedule adds one brief when due (once, even after the Mac slept
// through several), a bad cron line is refused with its reason, and turning one off stops it.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assert, test } from 'orca/testing';
import type * as TriggersModule from '../src/worker/triggers';

const { createTriggers, triggersTable } = (await import(
  '../dist/test/triggers.mjs' as string
)) as typeof TriggersModule;

test('a schedule adds one brief when due, and a bad cron line is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-triggers-'));
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 't.db'));
  triggersTable(db);
  const added: string[] = [];
  const t = createTriggers(db, {
    addBrief: (b) => void added.push(b.title),
    projectName: () => 'shop',
    log: () => undefined,
  });
  const now = Date.UTC(2026, 10, 25, 12, 0);
  const id = t.save(
    {
      title: 'Update the dependencies',
      projectId: 'p1',
      instructions: '',
      when: { kind: 'every', minutes: 60 },
      workflowId: 'free-form',
      agent: 'claude',
      on: true,
    },
    now,
  );
  assert.equal(t.tick(now + 30 * 60_000), 0, 'not due yet');
  // Asleep for five hours: due five times, but one brief.
  assert.equal(t.tick(now + 5 * 60 * 60_000), 1);
  assert.deepEqual(added, ['Update the dependencies']);
  assert.equal(t.list()[0]!.nextAt, now + 6 * 60 * 60_000, 'next is an hour after it fired');
  assert.throws(() =>
    t.save({
      title: 'x',
      projectId: 'p1',
      instructions: '',
      when: { kind: 'cron', cron: 'every day' },
      workflowId: 'w',
      agent: 'claude',
      on: true,
    }),
  );
  assert.throws(
    () =>
      t.save({
        title: 'x',
        projectId: 'p1',
        instructions: '',
        when: { kind: 'every', minutes: 1 },
        workflowId: 'w',
        agent: 'claude',
        on: true,
      }),
    /5 minutes/,
  );
  t.save({ ...t.list()[0]!, id, on: false, instructions: '', agent: 'claude' }, now);
  assert.equal(t.tick(now + 48 * 60 * 60_000), 0, 'off: nothing is added');
  assert.equal(t.list()[0]!.whenText, 'Every hour');
});

test('an assigned trigger waits for Add unless you set it to start on its own', async () => {
  const { checkWhen, whenText } = (await import(
    '../dist/test/triggers.mjs' as string
  )) as typeof TriggersModule;
  assert.equal(whenText({ kind: 'assigned' }), 'Tells you when a tracker item is assigned to you');
  assert.equal(whenText({ kind: 'assigned', autoStart: true }), 'When a tracker item is assigned to you');
  assert.equal(
    checkWhen({ kind: 'assigned', autoStart: 'yes' as unknown as boolean }),
    'Say whether assigned items start on their own.',
  );
  assert.equal(checkWhen({ kind: 'assigned', autoStart: false }), null);
});
