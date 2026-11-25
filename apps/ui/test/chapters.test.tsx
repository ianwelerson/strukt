import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
// Generous: these run a real engine, and the whole workspace's tests share the Mac at once.
const slow = { timeout: 15_000 };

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
  await screen.findByRole('heading', { level: 1, name: 'Yearly price' }, slow);
}

async function say(text: string, reply: string) {
  await userEvent.type(
    await screen.findByRole('textbox', { name: 'Message Claude' }, slow),
    `${text}{Enter}`,
  );
  await screen.findByText(reply, {}, slow);
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull(), slow);
}

describe('chapters', () => {
  it('suggests a new chapter when the context is full, and starts one from the edited handover', async () => {
    engine = startTestEngine({ mode: 'ai', small: () => '- Keep PriceTag\n- Rounding is next' });
    await openSpace(engine);
    // A long message fills the fake's context past 70%.
    await engine.core.ai.runtime.send(engine.spaceId, { text: `Read this: ${'x'.repeat(600_000)}` });
    const bar = await screen.findByText(/Context is \d+% full/, {}, slow);
    const hint = bar.parentElement!;
    await userEvent.click(within(hint).getByRole('button', { name: 'New chapter' }));

    const dialog = await screen.findByRole('dialog', { name: /Start a new chapter in "Yearly price"/ }, slow);
    const handover = within(dialog).getByRole('textbox', { name: /Handover/ });
    await waitFor(
      () => expect(handover).toHaveProperty('value', '- Keep PriceTag\n- Rounding is next'),
      slow,
    );
    await userEvent.type(handover, '\n- Use banker rounding');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Rounding');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start chapter 2' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), slow);
    expect(await screen.findByText('Carried into chapter 2', {}, slow)).toBeTruthy();
    const carried = screen.getByText('Carried into chapter 2').parentElement!;
    expect(within(carried).getByText('Use banker rounding')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Chapters' }).textContent).toContain('Chapter 2: Rounding');
    await say('Carry on', 'Done: Carry on.');
    expect(screen.getByLabelText(/Context \d+% full/).textContent).toMatch(/^[0-9]%/);
    expect(screen.queryByText(/Context is \d+% full/)).toBeNull();
  }, 60_000);

  it('reads chapter 1, asks about it without touching the live session, and uses it as a source', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await say('Build the toggle', 'Done: Build the toggle.');
    const chapter1 = engine.core.ai.store.openChapter(engine.spaceId)!;
    await act(async () => {
      await engine!.core.ai.chapters.start({
        spaceId: engine!.spaceId,
        handover: '- Toggle built',
        title: 'Polish',
      });
    });
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Chapters' }).textContent).toContain('Polish'),
      slow,
    );
    await say('Polish it', 'Done: Polish it.');
    const live = engine.core.ai.store.openChapter(engine.spaceId)!;
    const liveReceived = engine.fake.sessions.get(live.agentSessionId!)!.received.length;

    await userEvent.click(screen.getByRole('button', { name: 'Chapters' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /Yearly price/ }, slow));
    expect(await screen.findByText(/You're reading chapter 1/, {}, slow)).toBeTruthy();
    expect(screen.getByText('Build the toggle')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Message Claude' })).toBeNull();

    await userEvent.type(
      screen.getByRole('textbox', { name: 'Ask about chapter 1' }),
      'Why a toggle?{Enter}',
    );
    const asks = await screen.findByLabelText('Questions about chapter 1', {}, slow);
    expect(await within(asks).findByText('Done: Why a toggle?.', {}, slow)).toBeTruthy();
    expect(engine.fake.sessions.get(live.agentSessionId!)!.received.length).toBe(liveReceived);
    expect(engine.fake.started.at(-1)).toMatchObject({
      resume: chapter1.agentSessionId,
      fork: true,
      readOnly: true,
    });

    await userEvent.click(screen.getByRole('button', { name: 'Use as source' }));
    const box = await screen.findByRole('textbox', { name: 'Message Claude' }, slow);
    expect((box as HTMLTextAreaElement).value).toContain('From chapter 1, Yearly price:\n- Toggle built');
  }, 60_000);

  it('finds what was said in old chapters', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await say('Make rounding banker style', 'Done: Make rounding banker style.');
    await act(async () => {
      await engine!.core.ai.chapters.start({ spaceId: engine!.spaceId, handover: '- x' });
    });
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Chapters' }).textContent).toContain('Chapter 2'),
      slow,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Chapters' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Search chapters' }));
    const dialog = await screen.findByRole('dialog', { name: 'Search chapters' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Words to find' }), 'banker{Enter}');
    const [hit] = await within(dialog).findAllByRole('button', { name: /Chapter 1: Yearly price/ }, slow);
    await userEvent.click(hit!);
    expect(await screen.findByText(/You're reading chapter 1/, {}, slow)).toBeTruthy();
  }, 15_000);

  it('compacts the context from the chapter menu', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await say('Write a lot', 'Done: Write a lot.');
    await userEvent.click(screen.getByRole('button', { name: 'Chapters' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Compact the context now' }));
    expect(await screen.findByText('Context compacted.', {}, slow)).toBeTruthy();
    expect([...engine.fake.sessions.values()][0]!.compactions).toBe(1);
  });
});
