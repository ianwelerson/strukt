import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { defaultFakeScript, type FakeScript } from '@strukt/providers/testing';
import type { AgentEvent } from '@strukt/providers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useHome } from '../src/home/useHome';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
const slow = { timeout: 10_000 };

/** Home on the fake agent: start work through start_work, everything else the default way. */
const script: FakeScript = async function* (turn) {
  const tools = turn.session.options.hostTools?.tools;
  if (!tools) return yield* defaultFakeScript(turn);
  const said = turn.message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, '');
  if (/start working/i.test(said)) {
    const t = tools.find((x) => x.name === 'start_work')!;
    const args = {
      request: said,
      title: 'Pricing toggle',
      brief: ['Add a monthly / yearly toggle to the pricing page.'],
    };
    yield { type: 'tool_use', id: 'h1', name: 'mcp__strukt__start_work', input: args } as AgentEvent;
    const out = await t.run(args);
    yield { type: 'tool_result', toolUseId: 'h1', ok: !out.isError, output: out.text } as AgentEvent;
    yield { type: 'text', text: "Here's what I found before starting." };
    return;
  }
  yield { type: 'text', text: `You said: ${said}` };
};

beforeEach(async () => {
  engine = await startTestEngine({ fake: { script } });
  act(() => {
    useUi.setState({ route: { view: 'home' }, homeTab: 'chat' });
    useHome.setState({
      timeline: null,
      viewing: null,
      memoryOpen: false,
      error: null,
      preview: false,
      memory: [],
    });
  });
  await act(() => useWorkspace.getState().load());
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

describe('Home', () => {
  it('chats and shows a Ready to create card that creates nothing until you choose', slow, async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'What should we work on?' })).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Message Home' });
    const picker = await screen.findByRole('button', { name: 'Provider, model and effort' }, slow);
    expect(box.parentElement!.querySelector('button')).toBe(picker);
    await userEvent.type(box, 'Start working on web: add a pricing toggle{Enter}');
    const card = await screen.findByRole('group', { name: /Ready to create Pricing toggle/ }, slow);
    expect(within(card).getByText('Brief handed to the space')).toBeTruthy();
    // The level the space starts with: the project's, changeable on the card (ADR 0058).
    expect(within(card).getByRole('button', { name: 'Approvals' }).textContent).toContain('Ask for risky');
    expect(card.textContent).not.toContain('undefined');
    expect(screen.getByText("Here's what I found before starting.")).toBeTruthy();
    // Nothing exists until you click.
    expect(engine!.core.spaces.list({})).toHaveLength(1);
    expect(engine!.core.queue.list({})).toEqual([]);
    await userEvent.click(within(card).getByRole('button', { name: 'Add to queue' }));
    await waitFor(() => expect(engine!.core.queue.list({}).map((q) => q.title)).toEqual(['Pricing toggle']));
    expect(await within(card).findByText('Created')).toBeTruthy();
  });

  it('sends the spaces and projects you pick with the message', slow, async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'What should we work on?' });
    await userEvent.click(screen.getByRole('button', { name: 'Space' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Yearly price' }));
    await userEvent.click(screen.getByRole('button', { name: 'Project' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'web' }));
    expect(screen.getByLabelText('Goes with the message').textContent).toContain('Yearly price');
    await userEvent.type(screen.getByRole('textbox', { name: 'Message Home' }), 'How far is it?{Enter}');
    await screen.findByText(/You said: How far is it\?/, {}, slow);
    const sent = [...engine!.fake.sessions.values()].flatMap((x) => x.received.map((m) => m.text)).join('\n');
    expect(sent).toContain(`- Yearly price (${engine!.spaceId}, branch yearly-price)`);
    expect(sent).toContain(`- web (${engine!.projectId})`);
  });

  it('asks before running a confirm tool, and runs it on Confirm', slow, async () => {
    const chapter = engine!.home.store.createChapter({});
    const action = engine!.home.store.createAction({
      chapterId: chapter.id,
      kind: 'call',
      path: 'queue.addBrief',
      title: 'Add a brief',
      input: { title: 'Rename Button', projectId: engine!.projectId },
      found: { description: 'Adds a brief to the queue.' },
    });
    engine!.home.store.append(chapter.id, 'action', 'Add a brief', { actionId: action.id });
    render(<App />);
    const card = await screen.findByRole('group', { name: 'Confirm: Add a brief' }, slow);
    expect(within(card).getByText('Rename Button')).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }));
    expect(await within(card).findByText('Confirmed and done')).toBeTruthy();
    expect(engine!.core.queue.list({}).map((q) => q.title)).toEqual(['Rename Button']);
  });

  it('keeps memory you add in the panel and changes chapter settings', slow, async () => {
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Memory' }));
    const panel = await screen.findByRole('complementary', { name: 'What Home remembers' });
    await userEvent.type(
      within(panel).getByRole('textbox', { name: 'Add to rules' }),
      "Don't start after 19:00{Enter}",
    );
    expect(await within(panel).findByText("Don't start after 19:00")).toBeTruthy();
    expect(engine!.home.memory.list().map((m) => [m.group, m.source])).toEqual([['rules', 'you']]);
    await userEvent.type(
      within(panel).getByRole('textbox', { name: 'Add to projects' }),
      'web builds with `--filter`{Enter}',
    );
    const code = await within(panel).findByText('--filter', { selector: 'code' });
    expect(code.parentElement!.textContent).toBe('web builds with --filter');
    expect(within(panel).queryByText(/`/)).toBeNull();
    await userEvent.click(
      within(panel).getByRole('switch', { name: 'Start it automatically instead of suggesting' }),
    );
    await waitFor(() => expect(engine!.core.settings.get()['home.autoChapter']).toBe(true));
  });

  it('shows the overview with what needs you and every space', slow, async () => {
    engine!.core.inbox.add({
      kind: 'question',
      spaceId: engine!.spaceId,
      title: 'Round odd prices up?',
      blocking: false,
    });
    render(<App />);
    await userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    const needs = await screen.findByRole('region', { name: 'Needs you' }, slow);
    expect(await within(needs).findByText('Round odd prices up?')).toBeTruthy();
    const title = engine!.core.spaces.get(engine!.spaceId).title;
    expect(within(screen.getByRole('region', { name: 'Spaces today' })).getByText(title)).toBeTruthy();
  });
});

describe("Home's message times", () => {
  it('reads like the rest of Home, with no leading zero', async () => {
    const { Who } = await import('../src/home/Home');
    const at = new Date(2026, 10, 23, 9, 4).getTime();
    const { container } = render(<Who at={at} />);
    const expected = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    expect(container.textContent).toContain(expected);
    expect(container.textContent).not.toContain('09:04');
  });
});
