/**
 * Work › Up next › Scheduled (D34.3): the briefs that add themselves, with the next time, the
 * last skip, Run now and the switch, Add, and the mark on queue items a trigger added. Sample
 * data first, then the real engine.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useUi } from '../src/store';
import { nextText, useTriggers, whenText } from '../src/work/Scheduled';
import { useWork } from '../src/work/useWork';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 8000 };

const reset = () => {
  localStorage.clear();
  window.innerWidth = 1440;
  useTriggers.setState({ list: null });
  useWork.setState({ board: null, error: null, toast: null });
  useUi.setState({
    route: { view: 'work' },
    sidebar: {},
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
};

describe('words', () => {
  it('says when a brief adds itself', () => {
    expect(whenText({ kind: 'every', minutes: 30 })).toBe('Every 30 min');
    expect(whenText({ kind: 'every', minutes: 120 })).toBe('Every 2 h');
    expect(whenText({ kind: 'every', minutes: 1440 })).toBe('Every day');
    expect(whenText({ kind: 'every', minutes: 10_080 })).toBe('Every week');
    expect(whenText({ kind: 'cron', cron: '0 9 * * 1-5' })).toBe('Weekdays at 09:00');
    expect(whenText({ kind: 'cron', cron: '30 18 * * 1,4' })).toBe('Mondays and Thursdays at 18:30');
    expect(whenText({ kind: 'cron', cron: '0 7 * * *' })).toBe('Every day at 07:00');
    expect(whenText({ kind: 'cron', cron: '0 10 * * 0,6' })).toBe('Weekends at 10:00');
    expect(whenText({ kind: 'cron', cron: '5 4 * * 7' })).toBe('Sundays at 04:05');
    // Anything less common keeps the cron line.
    expect(whenText({ kind: 'cron', cron: '*/15 * * * *' })).toBe('On */15 * * * *');
    expect(whenText({ kind: 'cron', cron: '0 9 1 * *' })).toBe('On 0 9 1 * *');
    expect(whenText({ kind: 'event', event: 'pr_merged', anyProject: true })).toBe(
      'When a PR merges, any project',
    );
  });

  it('says the next time from today', () => {
    const now = new Date(2026, 10, 23, 8, 0).getTime();
    expect(nextText(new Date(2026, 10, 23, 9, 0).getTime(), now)).toBe('Next today 09:00');
    expect(nextText(new Date(2026, 10, 24, 9, 0).getTime(), now)).toBe('Next tomorrow 09:00');
    expect(nextText(new Date(2026, 10, 26, 9, 0).getTime(), now)).toBe('Next Thu 09:00');
  });
});

describe('on sample data', () => {
  beforeEach(reset);

  it('lists the scheduled briefs under Up next and marks what a trigger added', async () => {
    render(<App />);
    const next = await screen.findByRole('region', { name: 'Up next' });
    const sched = await within(next).findByRole('region', { name: 'Scheduled' });
    expect(within(sched).getAllByRole('listitem')).toHaveLength(3);
    expect(sched.textContent).toContain('Weekdays at 09:00');
    expect(sched.textContent).toContain('Next tomorrow 09:00');
    expect(sched.textContent).toContain('Skipped: Its last brief still waits in Up next');
    expect(
      within(sched).getByRole('switch', { name: 'Update dependencies on' }).getAttribute('aria-checked'),
    ).toBe('false');
    expect(within(sched).getAllByRole('button', { name: 'Run now' })).toHaveLength(3);
    // A name cut short in a narrow column still reads in full on hover.
    expect(within(sched).getByText('Update dependencies').getAttribute('title')).toBe('Update dependencies');
    const card = within(next)
      .getByText('Changelog page for 0.9', { selector: 'article *' })
      .closest('article')!;
    expect(within(card).getByTitle('A scheduled brief added it')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('filtered to one project', () => {
  beforeEach(reset);

  it('lists only its scheduled briefs and counts only its items on the provider chips', async () => {
    render(<App />);
    const next = await screen.findByRole('region', { name: 'Up next' });
    const sched = await within(next).findByRole('region', { name: 'Scheduled' });
    expect(within(sched).getAllByRole('listitem')).toHaveLength(3);
    const chips = screen.getByRole('radiogroup', { name: 'Show items from' });
    const count = (name: RegExp) => within(chips).getByRole('radio', { name }).textContent;
    const board = useWork.getState().board!;
    const api = board.cards.filter((c) => c.projectId === 'api');
    expect(api.length).toBeLessThan(board.cards.length);
    await userEvent.click(screen.getByRole('button', { name: 'Filter by project' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /api/ }));
    // Only api's brief, and its total, Linear and Brief counts.
    await waitFor(() => expect(within(sched).getAllByRole('listitem')).toHaveLength(1));
    expect(sched.textContent).toContain('Update dependencies');
    expect(sched.textContent).not.toContain('Morning docs pass');
    expect(count(/^All/)).toBe(`All ${api.length}`);
    expect(count(/Linear/)).toBe(`Linear ${api.filter((c) => c.provider === 'linear').length}`);
    expect(count(/^Brief/)).toBe(`Brief ${api.filter((c) => !c.provider).length}`);
    // A project with no scheduled briefs says so.
    await userEvent.click(screen.getByRole('button', { name: 'Filter by project' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /board/ }));
    await waitFor(() => expect(within(sched).queryAllByRole('listitem')).toHaveLength(0));
    expect(sched.textContent).toContain('Nothing scheduled for board.');
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('with the engine', () => {
  let engine: TestEngine;
  beforeEach(() => {
    reset();
    engine = startTestEngine({ mode: 'ai' });
  });
  afterEach(async () => {
    await engine.close();
  });

  it('adds a scheduled brief, runs it now and marks the item it added', async () => {
    render(<App />);
    const next = await screen.findByRole('region', { name: 'Up next' }, slow);
    const sched = await within(next).findByRole('region', { name: 'Scheduled' }, slow);
    await waitFor(() => expect(within(sched).queryAllByRole('listitem')).toHaveLength(0), slow);
    await userEvent.click(within(sched).getByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog', { name: 'Schedule a brief' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'Weekly cleanup');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Schedule brief' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Schedule a brief' })).toBeNull(), slow);
    const row = await within(sched).findByRole('listitem', {}, slow);
    expect(row.textContent).toContain('Weekly cleanup');
    expect(row.textContent).toContain('Weekdays at 09:00');
    expect(row.textContent).toMatch(/Next /);
    const [trigger] = engine.core.triggers.list({});
    expect(trigger?.when).toEqual({ kind: 'cron', cron: '0 9 * * 1-5' });

    await act(async () => {
      await userEvent.click(within(row).getByRole('button', { name: 'Run now' }));
    });
    await waitFor(
      () =>
        expect(
          within(next)
            .getByText('Weekly cleanup', { selector: 'article *' })
            .closest('article')
            ?.querySelector('[title="A scheduled brief added it"]'),
        ).toBeTruthy(),
      slow,
    );

    await userEvent.click(within(row).getByRole('switch', { name: 'Weekly cleanup on' }));
    await waitFor(() => expect(engine.core.triggers.get(trigger!.id).enabled).toBe(false), slow);
  });
});
