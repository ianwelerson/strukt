/** D5.7 in the window: Ask tabs, slash commands, @mentions and Take over. */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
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
const box = () => screen.findByRole('textbox', { name: 'Message Claude' }, slow);
const received = (e: TestEngine) =>
  [...e.fake.sessions.values()].flatMap((s) => s.received.map((m) => m.text));

async function firstTurn(e: TestEngine) {
  await userEvent.type(await box(), 'Fix the price{Enter}');
  await waitFor(() => expect(e.core.ai.timeline({ spaceId: e.spaceId }).live.status).toBe('idle'), slow);
  await waitFor(() => expect(e.core.ai.timeline({ spaceId: e.spaceId }).chapter?.canAsk).toBe(true), slow);
}

describe('slash commands', () => {
  it('suggests commands as you type / and sends the one you pick', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await userEvent.type(await box(), '/look');
    const list = await screen.findByRole('listbox', { name: 'Slash commands' }, slow);
    expect(within(list).getByText('/look-over')).toBeTruthy();
    await userEvent.keyboard('{Enter}');
    expect(((await box()) as HTMLTextAreaElement).value).toBe('/look-over ');
    await userEvent.type(await box(), 'the toggle{Enter}');
    await waitFor(
      () => expect(received(engine!).at(-1)).toMatch(/^Look over everything this branch changes/),
      slow,
    );
  });
});

describe('@mentions', () => {
  it("adds another space's branch to the message", async () => {
    engine = startTestEngine({ mode: 'ai' });
    engine.core.spaces.create({
      projectId: engine.projectId,
      title: 'Pricing toggle',
      branch: 'toggle',
      base: 'main',
    });
    await openSpace(engine);
    await act(() => useWorkspace.getState().load());
    await userEvent.click(await screen.findByRole('button', { name: 'Mention a space' }, slow));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Pricing toggle' }));
    await userEvent.type(await box(), 'Reuse its PriceTag{Enter}');
    await waitFor(() => expect(received(engine!).at(-1)).toContain('- Pricing toggle: branch toggle'), slow);
  });
});

describe('Ask tabs', () => {
  it('opens an Ask tab beside the agent and answers there without touching the session', async () => {
    engine = startTestEngine({ mode: 'editor' });
    await openSpace(engine);
    await firstTurn(engine);
    const before = received(engine).length;
    await userEvent.click(await screen.findByRole('button', { name: 'New Ask tab' }, slow));
    const tab = await screen.findByRole('tab', { name: /^Ask/ }, slow);
    expect(tab.getAttribute('aria-selected')).toBe('true');
    await userEvent.type(await screen.findByRole('textbox', { name: 'Ask in Ask' }), 'Why PriceTag?{Enter}');
    const view = await screen.findByTestId('ask-tab-panel');
    expect(await within(view).findByText(/Done: Why PriceTag\?/, {}, slow)).toBeTruthy();
    // The main session never heard the question.
    const main = [...engine.fake.sessions.values()].find((s) => !s.readOnly)!;
    expect(main.received.map((m) => m.text)).not.toContain('Why PriceTag?');
    expect(received(engine).length).toBe(before + 1);
    await userEvent.click(screen.getByRole('button', { name: 'Close Ask' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: /^Ask/ })).toBeNull());
    // Back on the conversation, with one header row: the agent's tab row goes with the last Ask tab.
    expect(screen.queryByRole('tablist', { name: 'Agents' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New Ask tab' })).toBeTruthy();
  });
});

describe('Take over', () => {
  it('hands the session to a terminal and back', async () => {
    engine = startTestEngine({ mode: 'ai' });
    await openSpace(engine);
    await firstTurn(engine);
    await userEvent.click(await screen.findByRole('button', { name: 'Take over' }, slow));
    expect(await screen.findByText(/Messages wait until you hand it back/, {}, slow)).toBeTruthy();
    expect(engine.core.ai.timeline({ spaceId: engine.spaceId }).live.takenOver).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Hand back' }));
    await waitFor(() =>
      expect(engine!.core.ai.timeline({ spaceId: engine!.spaceId }).live.takenOver).toBe(false),
    );
  });
});
