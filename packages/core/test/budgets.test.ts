/**
 * Monthly AI budgets: notices at the alert share and when reached, the queue paused, and new
 * turns held with a card to raise the budget or carry on once. Costs are recorded calls the
 * test writes; the fake agent spends no tokens.
 */
import { calls } from '@strukt/db';
import { newId } from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { monthStart, raisedLimit, raiseTo } from '../src';
import { makeFixture, waitFor, waitForAsync, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** Records an AI call that cost `usd`, for the space, or for no space. */
function spend(fx: Fixture, usd: number, opts: { at?: number; spaceId?: string | null } = {}) {
  fx.database.db
    .insert(calls)
    .values({
      id: newId('cal'),
      kind: 'turn',
      service: 'fake',
      spaceId: opts.spaceId === undefined ? fx.spaceId : opts.spaceId,
      costUsd: usd,
      startedAt: opts.at ?? Date.now(),
      outcome: 'ok',
    })
    .run();
}

const notices = (fx: Fixture) =>
  fx.database.events.list({ types: ['notification.sent'] }).map((e) => (e.data as { title: string }).title);

describe('monthly AI budgets', () => {
  it('has none until you set one, and counts only this calendar month', async () => {
    f = await makeFixture();
    spend(f, 500, { at: monthStart(Date.now()) - 1 });
    expect(f.core.budgets.status().budgets).toEqual([]);
    f.core.settings.set({ key: 'ai.monthlyBudget', value: 100 });
    spend(f, 12.5);
    expect(f.core.budgets.status().budgets).toEqual([
      expect.objectContaining({ scope: 'app', limitUsd: 100, spentUsd: 12.5, reached: false }),
    ]);
  });

  it('notifies once at the alert share and once when reached', async () => {
    f = await makeFixture();
    f.core.settings.set({ key: 'ai.monthlyBudget', value: 100 });
    f.core.settings.set({ key: 'ai.budgetReached', value: 'notify' });
    spend(f, 79);
    expect(f.core.budgets.tick()).toEqual([]);
    spend(f, 2);
    expect(f.core.budgets.tick()).toHaveLength(1);
    expect(f.core.budgets.tick()).toEqual([]);
    spend(f, 30);
    expect(f.core.budgets.tick()).toHaveLength(1);
    expect(f.core.budgets.tick()).toEqual([]);
    await waitFor(() => notices(f!).length === 2);
    expect(notices(f)).toEqual([
      'Your monthly AI budget is 80% used',
      'Your monthly AI budget of $100 is reached',
    ]);
    // Notify only: nothing waits.
    expect(f.core.budgets.holdFor(f.spaceId)).toBeNull();
    expect(f.core.budgets.queueHold(f.projectId)).toBeNull();
  });

  it('holds new turns with a card: carry on once sends what waits, then the budget applies again', async () => {
    f = await makeFixture();
    const { core, spaceId } = f;
    core.settings.set({ key: 'ai.monthlyBudget', value: 40 });
    spend(f, 50);
    const sent = await core.ai.runtime.send(spaceId, { text: 'Add the yearly toggle' });
    expect(sent.waiting?.text).toBe('Add the yearly toggle');
    expect(core.ai.runtime.state(spaceId).hold).toMatchObject({
      reason: 'budget',
      scope: 'app',
      limitUsd: 40,
    });
    const card = await waitFor(() =>
      core.inbox.list({ spaceId }).find((c) => c.title === 'The monthly AI budget of $40 is reached'),
    );
    expect(card.options.map((o) => o.label)).toEqual([
      'Raise it to $70',
      'Carry on once',
      'Wait until next month',
    ]);
    expect(await core.ai.runtime.releaseHeld()).toEqual([]);
    expect(() => core.ai.runtime.sendNow(spaceId, sent.waiting!.id)).toThrow(/budget is reached/);

    core.inbox.answer({ cardId: card.id, choice: 1 });
    await waitForAsync(
      async () =>
        f!.fake.sessions.size > 0 &&
        [...f!.fake.sessions.values()][0]!.received.some((m) => m.text === 'Add the yearly toggle'),
    );
    await waitFor(() => !core.ai.runtime.isRunning(spaceId));
    // The pass is used up: the next message waits again.
    await waitFor(() => core.budgets.holdFor(spaceId));
    expect((await core.ai.runtime.send(spaceId, { text: 'Now the docs' })).waiting).not.toBeNull();
  });

  it('raises the budget from the card, at the level it is set, and the message goes', async () => {
    f = await makeFixture();
    const { core, spaceId, projectId } = f;
    core.settings.set({ key: 'ai.projectBudget', value: 20, scope: { scope: 'project', id: projectId } });
    spend(f, 25);
    await core.ai.runtime.send(spaceId, { text: 'Fix the price' });
    const card = await waitFor(() =>
      core.inbox
        .list({ spaceId })
        .find((c) => c.title === "This project's monthly AI budget of $20 is reached"),
    );
    expect(card.options[0]!.label).toBe('Raise it to $40');
    core.inbox.answer({ cardId: card.id, choice: 0 });
    await waitForAsync(async () => core.settings.get({ projectId })['ai.projectBudget'] === 40);
    expect(core.settings.get()['ai.projectBudget']).toBe(0);
    await waitFor(
      () =>
        f!.fake.sessions.size > 0 &&
        [...f!.fake.sessions.values()][0]!.received.some((m) => m.text === 'Fix the price'),
    );
    expect(core.budgets.holdFor(spaceId)).toBeNull();
  });

  it('closes the card when the budget no longer holds (raised in Settings)', async () => {
    f = await makeFixture();
    const { core, spaceId } = f;
    core.settings.set({ key: 'ai.monthlyBudget', value: 10 });
    spend(f, 11);
    await core.ai.runtime.send(spaceId, { text: 'Go' });
    const card = await waitFor(() => core.inbox.list({ spaceId }).find((c) => /budget/.test(c.title)));
    core.settings.set({ key: 'ai.monthlyBudget', value: 500 });
    core.budgets.tick();
    expect(core.inbox.list({ spaceId }).find((c) => c.id === card.id)?.state).not.toBe('open');
  });

  it("pauses the queue for a project's budget set so, without holding turns", async () => {
    f = await makeFixture();
    const { core, spaceId, projectId } = f;
    core.settings.set({ key: 'ai.projectBudget', value: 5, scope: { scope: 'project', id: projectId } });
    core.settings.set({
      key: 'ai.budgetReached',
      value: 'pause',
      scope: { scope: 'project', id: projectId },
    });
    spend(f, 6);
    expect(core.budgets.queueHold(projectId)).toBe("This project's monthly AI budget of $5 is reached");
    expect(core.budgets.holdFor(spaceId)).toBeNull();
    core.queue.addBrief({ projectId, title: 'Waitlist export' });
    const result = await core.startQueued(() => ({ admit: true }));
    expect(result).toMatchObject({ heldBy: expect.stringMatching(/budget of \$5 is reached/) });
    // The project page shows its own budget.
    const overview = await core.projectOverview.get({ projectId });
    expect(overview.budget).toMatchObject({ scope: 'project', limitUsd: 5, spentUsd: 6, reached: true });
  });

  it('raises a quarter, in tens, and past what is spent', () => {
    expect(raisedLimit(40)).toBe(50);
    expect(raisedLimit(1000)).toBe(1250);
    expect(raisedLimit(3)).toBe(10);
    expect(raiseTo({ limitUsd: 40, spentUsd: 50 })).toBe(70);
  });
});
