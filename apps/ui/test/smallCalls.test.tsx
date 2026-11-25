import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { generatorDefinitions } from '@strukt/provider-openai-compatible';
import { startFakeChat, type FakeChat } from '@strukt/provider-openai-compatible/testing';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { priceText } from '../src/settings/SmallCalls';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 4000 };
let engine: TestEngine | undefined;
let ollama: FakeChat | undefined;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'ai',
    settingsProject: null,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  await engine?.close();
  await ollama?.close();
  engine = undefined;
  ollama = undefined;
});

/** The engine with the real text generators, Ollama's address on a fake server on this Mac. */
async function start() {
  ollama = await startFakeChat({ models: ['llama3.2:3b', 'qwen3:4b'], errorShape: 'string' });
  const server = ollama;
  engine = startTestEngine({
    experimental: (core, secrets) =>
      generatorDefinitions({
        secrets,
        config: (id) => core().settings.get()['ai.generators'][id] ?? {},
        price: (model) =>
          model === 'gpt-5-mini' ? { input: 0.25, output: 2, cacheRead: 0.025, cacheWrite: 0.25 } : undefined,
      }),
  });
  engine.core.settings.set({ key: 'ai.generators', value: { ollama: { baseUrl: server.base } } });
  return engine;
}

const smallCalls = () => screen.findByRole('button', { name: 'Small calls use' }, slow);

describe('Settings › AI › Small calls (D24.3)', () => {
  it('offers only the default agent while no text generator is on, and nothing calls one', async () => {
    await start();
    render(<App />);
    const select = await smallCalls();
    expect(select.textContent).toContain('The default agent');
    await userEvent.click(select);
    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitemradio')
        .map((o) => o.textContent),
    ).toEqual(['The default agent']);
    expect(ollama!.requests).toHaveLength(0);
  });

  it('offers a generator once it is on, lists its models and uses it, with no undefined', async () => {
    const e = await start();
    e.core.experimental.set({ providerId: 'ollama', on: true, confirmed: true });
    render(<App />);
    await userEvent.click(await smallCalls());
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Ollama (experimental)' }));
    // A model on this Mac costs nothing, so nothing asks first.
    await waitFor(() => expect(e.core.settings.get()['ai.smallCalls']).toBe('ollama'), slow);
    expect(await screen.findByTestId('generator-price', {}, slow)).toHaveProperty(
      'textContent',
      'Free on this Mac',
    );
    // Models come from the endpoint.
    const model = await screen.findByRole('button', { name: 'Ollama model' }, slow);
    await waitFor(() => expect((model as HTMLButtonElement).disabled).toBe(false), slow);
    await userEvent.click(model);
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'qwen3:4b' }));
    await waitFor(() => expect(e.core.settings.get()['ai.generators'].ollama?.model).toBe('qwen3:4b'), slow);
    expect(e.core.ai.registry.defaultId('small_model')).toBe('ollama');
    // Ollama needs no key, so no key row.
    expect(screen.queryByRole('textbox', { name: 'Ollama API key' })).toBeNull();
    expect(screen.queryByLabelText('Ollama API key')).toBeNull();
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });

  it('asks before small calls go to an account that bills, and saves its key to the Keychain only', async () => {
    const e = await start();
    e.core.experimental.set({ providerId: 'openai', on: true, confirmed: true });
    render(<App />);
    await userEvent.click(await smallCalls());
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'OpenAI (experimental)' }));
    const dialog = await screen.findByRole('dialog', {}, slow);
    expect(dialog.textContent).toContain('billed to your OpenAI account');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep the default agent' }));
    expect(e.core.settings.get()['ai.smallCalls']).toBe('');

    await userEvent.click(await smallCalls());
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'OpenAI (experimental)' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Use OpenAI' }),
    );
    await waitFor(() => expect(e.core.settings.get()['ai.smallCalls']).toBe('openai'), slow);
    const key = await screen.findByLabelText('OpenAI API key', {}, slow);
    expect(key.getAttribute('type')).toBe('password');
    await userEvent.type(key, 'sk-test-0123456789abcdef');
    await userEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(async () =>
      expect(await e.secrets.get('generator.openai.apiKey')).toBe('sk-test-0123456789abcdef'),
    );
    expect(JSON.stringify(e.core.settings.get())).not.toContain('sk-test');
    expect(await screen.findByRole('button', { name: 'Forget key' }, slow)).toBeTruthy();
    expect(document.body.textContent).not.toContain('sk-test');
  });
});

describe('the price line', () => {
  it('says free, estimated or Unknown price, never a guess', () => {
    expect(priceText({ local: true, price: null, model: 'x' })).toBe('Free on this Mac');
    expect(priceText({ local: false, price: null, model: 'mystery' })).toBe(
      'Unknown price. Its tokens still count.',
    );
    expect(
      priceText({ local: false, price: { input: 0.25, output: 2, cacheRead: 0, cacheWrite: 0 }, model: 'm' }),
    ).toBe('$0.25 in, $2 out per million tokens, estimated');
    expect(priceText({ local: false, price: null, model: '' })).toBe('Choose a model to see its price');
  });
});

describe('usage by model (D24.4)', () => {
  it('shows Unknown price for a model with no price, and free for one on this Mac', async () => {
    const { UsageDialog } = await import('../src/views/UsageDialog');
    const { useActivity } = await import('../src/data/activity');
    const base = useActivity.getState().usage;
    const row = (
      model: string,
      price: { input: number; output: number; cacheRead: number; cacheWrite: number } | null,
    ) => ({
      model,
      input: 1200,
      output: 300,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0,
      tokens: 1500,
      price,
    });
    useActivity.setState({
      loadUsage: async () => {},
      loadBudget: async () => {},
      usage: {
        ...base,
        byModel: [
          row('mystery-model', null),
          row('llama3.2:3b', { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
        ],
      },
    });
    render(<UsageDialog open onOpenChange={() => {}} spaces={[]} projects={[]} />);
    const table = await screen.findByRole('table', { name: 'By model' });
    const mystery = within(table).getByText('mystery-model').closest('[role="row"]')!;
    expect(within(mystery as HTMLElement).getAllByText('Unknown price').length).toBe(2);
    const local = within(table).getByText('llama3.2:3b').closest('[role="row"]')!;
    expect(within(local as HTMLElement).getByText('Free on this Mac')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });
});
