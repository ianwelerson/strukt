import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { TimelineView } from '../src/ai/Timeline';
import type { Entry } from '../src/ai/types';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
const slow = { timeout: 4000 };

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'rail' },
    peek: false,
    focus: false,
    switcherOpen: false,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

async function openSpace(e: TestEngine) {
  render(<App />);
  await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
  act(() => useUi.getState().go({ space: e.spaceId }));
  await screen.findByRole('heading', { level: 1, name: 'Yearly price' });
}

const box = () => screen.getByRole('textbox', { name: 'Message Claude' });
const answered = (text: string) =>
  waitFor(
    () => expect(within(screen.getByTestId('timeline')).getByText(`Done: ${text}.`)).toBeTruthy(),
    slow,
  );

describe('edit an earlier message (D22.1)', () => {
  it('sends it again from there and folds what came after into the earlier attempt', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await screen.findByRole('textbox', { name: 'Message Claude' }, slow);
    for (const text of ['one', 'two', 'three']) {
      await userEvent.type(box(), `${text}{Enter}`);
      await answered(text);
    }
    const timeline = screen.getByTestId('timeline');
    const two = within(timeline).getByText('two').closest('[class*="userWrap"]') as HTMLElement;
    fireEvent.click(within(two).getByRole('button', { name: 'Edit and resend' }));
    const edit = screen.getByRole('textbox', { name: 'Edit your message' });
    expect((edit as HTMLTextAreaElement).value).toBe('two');
    await userEvent.clear(edit);
    await userEvent.type(edit, 'two, better');
    // The edit state: your text, Cancel and Send again. Files stay as they are.
    expect(screen.getByText(/Files stay as they are/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    await answered('two, better');

    // Two and three stay readable under the fold, one stays as it was.
    const fold = await screen.findByRole('button', { name: /Show the earlier attempt \(4 messages/ });
    expect(within(timeline).queryByText('three')).toBeNull();
    expect(within(timeline).getByText('one')).toBeTruthy();
    expect(within(timeline).getByTestId('rollback').textContent).toContain('Files stay as they are.');
    fireEvent.click(fold);
    expect(within(timeline).getByText('three')).toBeTruthy();
    // Messages in the earlier attempt can't be edited again.
    const three = within(timeline).getByText('three').closest('[class*="userWrap"]') as HTMLElement;
    expect(within(three).queryByRole('button', { name: 'Edit and resend' })).toBeNull();
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('the earlier attempt in the timeline', () => {
  const entry = (
    seq: number,
    kind: Entry['kind'],
    text: string,
    data: Record<string, unknown> = {},
  ): Entry => ({
    seq,
    chapterId: 'ch',
    turnId: `t${seq}`,
    kind,
    text,
    data,
    at: 1000 + seq,
  });
  const mark = (seq: number, from: number, to: number, fileCount: number, files: string[] = []) =>
    entry(seq, 'system', 'You edited a message. The earlier attempt is kept above it.', {
      rollback: { from, to, turns: ['t'], files, fileCount },
    });

  it('offers to revert the files only when its turns changed some, and only until you did', async () => {
    let reverted: number | null = null;
    const entries = [
      entry(1, 'user', 'first'),
      entry(2, 'assistant', 'ok'),
      entry(3, 'user', 'second'),
      entry(4, 'assistant', 'edited a file'),
      mark(5, 3, 4, 2, ['src/limiter.ts', 'src/limiter.test.ts']),
      entry(6, 'user', 'second, again'),
    ];
    const { rerender } = render(
      <TimelineView
        entries={entries}
        live={null}
        agent="Claude"
        onRevertAttempt={async (seq) => void (reverted = seq)}
      />,
    );
    expect(screen.getByTestId('rollback').textContent).toBe(
      "You edited a message. The earlier attempt changed 2 files. They stay as they are.Revert these turns' changes…",
    );
    fireEvent.click(screen.getByRole('button', { name: "Revert these turns' changes…" }));
    // It asks first, naming the turn and each file: nothing reverts until you confirm.
    const sure = await screen.findByRole('dialog', { name: "Revert the AI's changes from turn 2?" });
    expect(sure.textContent).toContain(
      'These go back to how they were before turn 2. Your own edits and the changes from later turns stay.',
    );
    const files = within(within(sure).getByRole('list', { name: 'Files' })).getAllByRole('listitem');
    expect(files.map((f) => f.textContent)).toEqual([
      'src/limiter.tsTurn 2 lines only',
      'src/limiter.test.tsTurn 2 lines only',
    ]);
    expect(reverted).toBeNull();
    fireEvent.click(within(sure).getByRole('button', { name: 'Revert turn 2' }));
    await waitFor(() => expect(reverted).toBe(5));
    rerender(
      <TimelineView
        entries={[
          ...entries,
          entry(7, 'system', "Reverted the earlier attempt's changes in 2 files.", { revertedAttempt: 5 }),
        ]}
        live={null}
        agent="Claude"
        onRevertAttempt={async () => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: "Revert these turns' changes…" })).toBeNull();
    expect(screen.getByText("Reverted the earlier attempt's changes in 2 files.")).toBeTruthy();
  });

  it('offers Undo for 10 s after a revert, and the revert button again once undone', async () => {
    const undone: number[] = [];
    const entries = [
      entry(1, 'user', 'first'),
      entry(2, 'user', 'second'),
      entry(3, 'user', 'third'),
      entry(4, 'assistant', 'edited'),
      mark(5, 2, 4, 1, ['waitlist.ts']),
      entry(6, 'user', 'second, again'),
    ];
    const props = {
      live: null,
      agent: 'Claude',
      onRevertAttempt: async () => Date.now() + 10_000,
      onUndoRevert: async (seq: number) => void undone.push(seq),
    };
    const { rerender } = render(<TimelineView entries={entries} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: "Revert these turns' changes…" }));
    const sure = await screen.findByRole('dialog', { name: "Revert the AI's changes from turns 2 to 3?" });
    expect(sure.textContent).toContain('Turns 2 to 3 lines only');
    expect(sure.textContent).toContain('You can undo for 10 s after.');
    fireEvent.click(within(sure).getByRole('button', { name: 'Revert turns 2 to 3' }));
    const reverted = [
      ...entries,
      entry(7, 'system', "Reverted the earlier attempt's changes in 1 file.", { revertedAttempt: 5 }),
    ];
    rerender(<TimelineView entries={reverted} {...props} />);
    const undo = await screen.findByRole('button', { name: 'Undo' });
    expect(screen.getByTestId('rollback').textContent).toContain(
      "Reverted the AI's changes from turns 2 to 3. Undo stays for 10 s.",
    );
    fireEvent.click(undo);
    await waitFor(() => expect(undone).toEqual([5]));
    rerender(
      <TimelineView
        entries={[...reverted, entry(8, 'system', 'Undid the revert.', { undidRevert: 5 })]}
        {...props}
      />,
    );
    // Undone: the files are the AI's again, so the revert is offered again.
    expect(await screen.findByRole('button', { name: "Revert these turns' changes…" })).toBeTruthy();
  });

  it('folds an earlier attempt inside a later one', () => {
    render(
      <TimelineView
        entries={[
          entry(1, 'user', 'a'),
          entry(2, 'user', 'b'),
          entry(3, 'user', 'c'),
          mark(4, 3, 3, 0),
          entry(5, 'user', 'c2'),
          mark(6, 2, 5, 0),
          entry(7, 'user', 'b2'),
        ]}
        live={null}
        agent="Claude"
      />,
    );
    // One fold at the top level: the inner attempt is inside it.
    const outer = screen.getAllByRole('button', { name: /earlier attempt/ });
    expect(outer).toHaveLength(1);
    fireEvent.click(outer[0]!);
    expect(screen.getAllByRole('button', { name: /earlier attempt/ })).toHaveLength(2);
    expect(screen.getByText('c2')).toBeTruthy();
    expect(screen.queryByText('c')).toBeNull();
  });
});

describe('prompt suggestions (D22.4)', () => {
  it('shows the suggestion above the box after a turn, and a click fills the box without sending', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await screen.findByRole('textbox', { name: 'Message Claude' }, slow);
    await userEvent.type(box(), 'hello{Enter}');
    await answered('hello');
    const chips = await screen.findByLabelText('Suggested next message', {}, slow);
    const chip = within(chips).getByRole('button', { name: 'Run the tests' });
    fireEvent.click(chip);
    expect((box() as HTMLTextAreaElement).value).toBe('Run the tests');
    // Nothing was sent: the only message is yours.
    const timeline = screen.getByTestId('timeline');
    expect(within(timeline).queryByText('Run the tests')).toBeNull();
    // With text in the box, the suggestion steps aside.
    expect(screen.queryByLabelText('Suggested next message')).toBeNull();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('shows none while the setting is off', async () => {
    engine = startTestEngine({ mode: 'ai' });
    engine.core.settings.set({ key: 'ai.promptSuggestions', value: false });
    await openSpace(engine);
    await screen.findByRole('textbox', { name: 'Message Claude' }, slow);
    await userEvent.type(box(), 'hello{Enter}');
    await answered('hello');
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByLabelText('Suggested next message')).toBeNull();
  });
});
