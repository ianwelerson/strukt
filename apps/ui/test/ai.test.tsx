import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { aiHunksIn, parseDiff, splitDiff } from '../src/ai/Changes';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
const slow = { timeout: 4000 };
/** For the busiest flows (a git repo, a turn and a diff): the whole workspace's tests share the Mac. */
const loaded = { timeout: 15_000 };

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

/** Renders the app connected to the test engine and opens the space. */
async function openSpace(e: TestEngine) {
  render(<App />);
  await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), loaded);
  act(() => useUi.getState().go({ space: e.spaceId }));
  await screen.findByRole('heading', { level: 1, name: 'Yearly price' }, loaded);
}

const box = () => screen.getByRole('textbox', { name: 'Message Claude' });

describe('AI mode', () => {
  it('opens a space that defaults to AI mode with the chat centered and the Changes list', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    expect(await screen.findByTestId('conversation-center', {}, slow)).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Changes' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'AI' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByTestId('conversation-panel')).toBeNull();
  });

  it('sends a message and shows the work and the answer', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Message Claude' }, slow),
      'Fix the price{Enter}',
    );
    const timeline = screen.getByTestId('timeline');
    expect(await within(timeline).findByText('Fix the price')).toBeTruthy();
    expect(await within(timeline).findByText('Done: Fix the price.', {}, slow)).toBeTruthy();
    const fold = within(timeline).getByRole('button', { name: /Show the work \(1 step/ });
    await userEvent.click(fold);
    // The verb, then the file once, as its link.
    const step = within(timeline).getByText('Read').closest('[class*="stepRow"]')!;
    expect(step.textContent).toBe('ReadREADME.md');
    expect(box()).toHaveProperty('value', '');
  });

  it('shows the working row, holds a message for the turn, gives it back, and stops', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Message Claude' }, slow),
      'Long job [[slow]{Enter}',
    );
    const status = await screen.findByRole('status', {}, slow);
    await waitFor(() => expect(status.textContent).toContain('Read README.md'), slow);
    expect(box().getAttribute('placeholder')).toMatch(/waits for this turn/);

    await userEvent.type(box(), 'And then the tests{Enter}');
    const waiting = await screen.findByLabelText('Waiting for this turn to end', {}, slow);
    expect(within(waiting).getByText('And then the tests')).toBeTruthy();
    await userEvent.click(within(waiting).getByRole('button', { name: 'Take it back' }));
    await waitFor(() => expect(screen.queryByLabelText('Waiting for this turn to end')).toBeNull(), slow);
    expect(box()).toHaveProperty('value', 'And then the tests');

    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull(), slow);
    expect(engine.core.ai.usage({ spaceId: engine.spaceId }).turns[0]!.status).toBe('interrupted');
  });

  it('sends a waiting message into the running turn with Send now', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Message Claude' }, slow),
      'Long job [[slow]{Enter}',
    );
    await screen.findByRole('status', {}, slow);
    await userEvent.type(box(), 'Use euros{Enter}');
    const waiting = await screen.findByLabelText('Waiting for this turn to end', {}, slow);
    await userEvent.click(within(waiting).getByRole('button', { name: 'Send now' }));
    expect(await screen.findByText('Sent into the running turn', {}, slow)).toBeTruthy();
    const record = [...engine.fake.sessions.values()][0]!;
    expect(record.folded.map((m) => m.text)).toEqual(['Use euros']);
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
  });

  it('lists a changed file and opens it as a diff, then goes to the editor', async () => {
    engine = startTestEngine({
      mode: 'ai',
      fake: {
        script: async function* () {
          writeFileSync(join(engine!.folder, 'price.ts'), 'export const price = 10;\n');
          yield {
            type: 'tool_use',
            id: 'e1',
            name: 'Write',
            input: { file_path: join(engine!.folder, 'price.ts') },
          };
          yield { type: 'text', text: 'Wrote price.ts.' };
        },
      },
    });
    const { git } = await import('@strukt/git');
    await git(['init', '-q', '-b', 'main', engine.folder], { cwd: engine.folder });
    await openSpace(engine);
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Message Claude' }, slow),
      'Add a price{Enter}',
    );
    await screen.findByText('Wrote price.ts.', {}, slow);
    const changes = screen.getByRole('complementary', { name: 'Changes' });
    const file = await within(changes).findByRole('button', { name: /price\.ts/ }, { timeout: 7000 });
    expect(within(file).getByLabelText('Changed by the AI')).toBeTruthy();
    await userEvent.click(file);
    const diff = await screen.findByRole('region', { name: 'Diff of price.ts' }, slow);
    expect(await within(diff).findByText(/export const price = 10;/, {}, slow)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Diff of price.ts' })).toBeNull());
    // While the diff was open the panel showed Checks; back on Changes, the list is new.
    await userEvent.click(
      within(screen.getByRole('complementary', { name: 'Changes' })).getByRole('button', {
        name: /price\.ts/,
      }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open in editor' }));
    expect(await screen.findByTestId('conversation-panel', {}, slow)).toBeTruthy();
    await waitFor(() => expect(engine!.core.spaces.get(engine!.spaceId).mode).toBe('editor'));
  }, 15_000);

  it('switches the model from the composer', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    const picker = await screen.findByRole('button', { name: 'Provider, model and effort' }, slow);
    await waitFor(() => expect(picker.textContent).toContain('Fake large'), slow);
    await userEvent.click(picker);
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Fake small' }));
    await waitFor(
      () =>
        expect(screen.getByRole('button', { name: 'Provider, model and effort' }).textContent).toContain(
          'Fake small',
        ),
      slow,
    );
    expect(engine.core.spaces.get(engine.spaceId).model).toBe('fake-small');
  });
});

describe('Editor mode', () => {
  it('shows the AI on the right and remembers the mode per space', async () => {
    engine = startTestEngine();
    await openSpace(engine);
    expect(await screen.findByTestId('conversation-panel', {}, slow)).toBeTruthy();
    await userEvent.click(
      within(screen.getByRole('tablist', { name: 'Space view' })).getByRole('tab', { name: 'AI' }),
    );
    expect(await screen.findByTestId('conversation-center')).toBeTruthy();
    await waitFor(() => expect(engine!.core.spaces.get(engine!.spaceId).mode).toBe('ai'));
    fireEvent.keyDown(window, { key: 'a', metaKey: true, ctrlKey: true });
    expect(await screen.findByTestId('conversation-panel')).toBeTruthy();
  });
});

describe('AI mode diff', () => {
  it('reverts only the hunk you pick, and keeps another', async () => {
    const ident = {
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    };
    const lines = Array.from({ length: 12 }, (_, i) => `const v${i} = ${i};`);
    engine = startTestEngine({
      mode: 'ai',
      fake: {
        script: async function* () {
          const file = join(engine!.folder, 'price.ts');
          const now = readFileSync(file, 'utf8')
            .replace('v1 = 1', 'v1 = 100')
            .replace('v10 = 10', 'v10 = 1000');
          writeFileSync(file, now);
          yield { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: file } };
          yield { type: 'text', text: 'Changed two values.' };
        },
      },
    });
    const { git } = await import('@strukt/git');
    writeFileSync(join(engine.folder, 'price.ts'), `${lines.join('\n')}\n`);
    await git(['init', '-q', '-b', 'main', engine.folder], { cwd: engine.folder });
    await git(['add', '.'], { cwd: engine.folder });
    await git(['commit', '-q', '-m', 'init'], { cwd: engine.folder, env: ident });
    await openSpace(engine);
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Message Claude' }, loaded),
      'Raise{Enter}',
    );
    await screen.findByText('Changed two values.', {}, loaded);
    const changes = screen.getByRole('complementary', { name: 'Changes' });
    await userEvent.click(await within(changes).findByRole('button', { name: /price\.ts/ }, loaded));
    const diff = await screen.findByRole('region', { name: 'Diff of price.ts' }, loaded);
    await waitFor(() => expect(within(diff).getAllByText('@@ turn 1 @@')).toHaveLength(2), loaded);
    // Side by side: the old line on the left, the AI's on the right.
    expect(within(diff).getByText('const v1 = 1;')).toBeTruthy();
    expect(within(diff).getByText('const v1 = 100;')).toBeTruthy();

    // The first Revert… is the file's, then one per hunk. Each asks first.
    await userEvent.click(within(diff).getAllByRole('button', { name: 'Revert…' })[2]!);
    const confirm = await screen.findByRole('dialog', { name: 'Revert this change?' }, loaded);
    expect(within(confirm).getByText(/Your own edits stay/)).toBeTruthy();
    await userEvent.click(within(confirm).getByRole('button', { name: 'Revert' }));
    await waitFor(() => expect(within(diff).getAllByText('@@ turn 1 @@')).toHaveLength(1), loaded);
    const file = readFileSync(join(engine.folder, 'price.ts'), 'utf8');
    expect(file).toContain('const v10 = 10;');
    expect(file).toContain('const v1 = 100;');

    await userEvent.click(within(diff).getAllByRole('button', { name: 'Keep' })[1]!);
    await waitFor(() => expect(within(diff).queryByText('@@ turn 1 @@')).toBeNull(), loaded);
    expect(readFileSync(join(engine.folder, 'price.ts'), 'utf8')).toContain('const v1 = 100;');
  }, 60_000);

  it('pairs removed and added lines side by side and finds the AI hunks in each', () => {
    const hunks = splitDiff(parseDiff('@@ -3,3 +3,4 @@\n a\n-b\n+c\n+d\n e\n'));
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ from: 3, to: 6 });
    expect(hunks[0]!.rows.map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
      ['a', 'a'],
      ['b', 'c'],
      [null, 'd'],
      ['e', 'e'],
    ]);
    const ai = { line: 4 } as Parameters<typeof aiHunksIn>[1][number];
    expect(aiHunksIn(hunks[0]!, [ai])).toEqual([ai]);
    expect(aiHunksIn(hunks[0]!, [{ ...ai, line: 9 }])).toEqual([]);
  });
});

describe('offline', () => {
  it('holds a message while offline and offers Send anyway', async () => {
    const net = { up: true };
    engine = startTestEngine({ mode: 'ai', probe: async () => net.up });
    await openSpace(engine);
    net.up = false;
    await engine.core.travel.connectivity.check();
    await userEvent.type(box(), 'Fix the typo{Enter}');
    const waiting = await screen.findByLabelText('Waiting to be sent', {}, slow);
    expect(within(waiting).getByText('Fix the typo')).toBeTruthy();
    expect(screen.getByText(/Send anyway sends one now/)).toBeTruthy();
    await userEvent.click(within(waiting).getByRole('button', { name: 'Send anyway' }));
    // It goes now, and the turn getting through counts as being online.
    await waitFor(() => expect(screen.queryByLabelText('Waiting to be sent')).toBeNull(), slow);
    await waitFor(() => expect(engine!.core.travel.offline()).toBe(false), slow);
  });
});

describe('parseDiff', () => {
  it('shows two questions from one turn as cards, and answers one', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await userEvent.type(box(), 'Plan it, ask twice{Enter}');
    const timeline = screen.getByTestId('timeline');
    const first = await within(timeline).findByRole('region', { name: 'Which way should I go?' }, slow);
    expect(within(timeline).getByRole('region', { name: 'Keep the old name?' })).toBeTruthy();
    expect(within(first).getByText('needs you')).toBeTruthy();
    expect(within(first).getByRole('button', { name: /The first way\s*\(recommended\)/ })).toBeTruthy();
    // Needs you follows the Inbox's events: no refresh needed.
    await waitFor(() => expect(useWorkspace.getState().needsYou).toEqual({ [engine!.spaceId]: 2 }), slow);

    await userEvent.click(within(first).getByRole('button', { name: /The second way/ }));
    await waitFor(() => expect(within(first).getByText('answered')).toBeTruthy(), slow);
    // The answer goes to the agent as your reply.
    expect(await within(timeline).findByText(/Done: Which way should I go\?/, {}, slow)).toBeTruthy();
    expect(engine.core.inbox.list().map((c) => c.title)).toEqual(['Keep the old name?']);
  });

  it('asks before a command the guard does not allow, and runs it once you allow it', async () => {
    engine = startTestEngine({
      mode: 'ai',
      guard: (call) =>
        String(call.input.command).startsWith('curl')
          ? { decision: 'ask', reason: 'curl goes to the network.' }
          : { decision: 'allow' },
    });
    await openSpace(engine);
    await userEvent.type(box(), 'run: curl https://example.com{Enter}');
    const card = await screen.findByRole('region', { name: 'Run this command?' }, slow);
    expect(within(card).getByText('needs you')).toBeTruthy();
    expect(within(card).getByText('curl https://example.com')).toBeTruthy();
    expect(within(card).getByText('curl goes to the network.')).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(within(card).getByText('allowed')).toBeTruthy(), slow);
    expect(await within(screen.getByTestId('timeline')).findByText(/Done: run: curl/, {}, slow)).toBeTruthy();
  });

  it('offers Always allow when the guard can, and saves it for the project', async () => {
    engine = startTestEngine({
      mode: 'ai',
      guard: (call) =>
        String(call.input.command).startsWith('pnpm install')
          ? { decision: 'ask', reason: 'pnpm isn’t on the list.', alwaysAllow: 'pnpm install' }
          : { decision: 'allow' },
    });
    await openSpace(engine);
    await userEvent.type(box(), 'run: pnpm install --frozen-lockfile{Enter}');
    const card = await screen.findByRole('region', { name: 'Run this command?' }, slow);
    expect(within(card).getByRole('button', { name: 'Allow once' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Don’t allow' })).toBeTruthy();
    expect(card.textContent).not.toContain('undefined');
    await userEvent.click(within(card).getByRole('button', { name: 'Always allow pnpm install…' }));
    // It asks first, since it changes what runs without asking.
    const sure = await screen.findByRole('dialog', { name: 'Always allow pnpm install in this project?' });
    await userEvent.click(within(sure).getByRole('button', { name: 'Always allow' }));
    await waitFor(() => expect(within(card).getByText('allowed for good')).toBeTruthy(), slow);
    // The line saying it isn't on the list goes once it is.
    expect(card.textContent).not.toContain('isn’t on the list');
    expect(card.textContent).toContain('pnpm install now runs without asking in this project.');
    const projectId = engine.core.spaces.get(engine.spaceId).projectId;
    expect(engine.core.alwaysAllow.list({ projectId })).toEqual(['pnpm install']);
  });

  it('numbers old and new lines', () => {
    const rows = parseDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,2 +3,2 @@ f\n a\n-b\n+c\n');
    expect(rows).toEqual([
      { kind: 'hunk', text: '@@ -3,2 +3,2 @@ f' },
      { kind: 'ctx', text: 'a', a: 3, b: 3 },
      { kind: 'del', text: 'b', a: 4 },
      { kind: 'add', text: 'c', b: 4 },
    ]);
  });
});
