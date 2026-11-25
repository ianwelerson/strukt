/**
 * Round 3c (R3c-1, R3c-2): the Official badge right after a server's name everywhere, who
 * publishes a server where you connect it, what a server needs up front and what folds away,
 * and Add an MCP server's registry search and headers table.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddMcpServer, type KnownServer } from '../src/mcp/AddMcpServer';
import { connectPlan, rowProblems } from '../src/mcp/connectFields';
import { OfficialBadge } from '../src/mcp/McpOrigin';
import { CatalogCard } from '../src/skills/Catalog';
import type { McpOrigin } from '@strukt/shared/browser';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

const noUndefined = () => expect(document.body.textContent).not.toMatch(/undefined/);

function bridge() {
  const write = vi.fn(async () => ({ id: 'neon', status: 'connected', error: null }));
  const query = vi.fn(
    async (path: string, input: { displayName?: string; config?: { url?: string; command?: string } }) => {
      if (path === 'mcp.preview')
        return {
          id: 'neon',
          displayName: input.displayName,
          transport: 'http',
          command: input.config?.url ?? input.config?.command ?? '',
          env: [],
          runs: 'Connects to mcp.neon.tech over HTTP.',
          warnings: [],
          taken: false,
        };
      return null;
    },
  );
  window.strukt = { write, query } as unknown as typeof window.strukt;
  return { write, query };
}

const official = (service: string): McpOrigin => ({
  official: true,
  service,
  publisher: service,
  gateway: false,
  basis: 'known',
});

/** Neon as the MCP Registry lists it: an optional key in Authorization and a read-only header. */
const NEON: KnownServer = {
  displayName: 'Neon',
  source: 'registry',
  registryName: 'com.neon/mcp',
  config: {
    transport: 'http',
    url: 'https://mcp.neon.tech/mcp',
    headers: { 'x-read-only': 'false' },
    secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
  },
  inputs: [
    {
      name: 'Authorization',
      description: 'Optional Bearer token with a Neon API key.',
      required: false,
      secret: true,
      default: null,
    },
    {
      name: 'x-read-only',
      description: 'Optional header to enable read-only mode for tool filtering.',
      required: false,
      secret: false,
      default: 'false',
    },
  ],
  origin: official('Neon'),
  repository: 'https://github.com/neondatabase/mcp-server-neon',
};

describe('what a server needs up front (R3c-2)', () => {
  it('takes an optional Authorization as a sign-in choice and folds the optional headers', () => {
    const plan = connectPlan(NEON.config, NEON.inputs);
    expect(plan.auth).toMatchObject({ name: 'Authorization', mode: 'choice' });
    expect(plan.secrets).toEqual([]);
    expect(plan.plain).toEqual([]);
    expect(plan.optionalPlain.map((i) => i.name)).toEqual(['x-read-only']);
  });

  it('keeps a needed key and a secret the registry doesn’t describe up front', () => {
    const plan = connectPlan(
      { transport: 'stdio', command: 'npx', args: ['-y', 'x'], secretEnv: ['X_KEY', 'X_EXTRA'] },
      [
        { name: 'X_KEY', description: '', required: true, secret: true, default: null },
        {
          name: 'X_EXTRA',
          description: 'Only for EU accounts.',
          required: false,
          secret: true,
          default: null,
        },
        { name: 'X_REGION', description: 'Where it runs.', required: false, secret: false, default: null },
      ],
    );
    expect(plan.auth).toBeNull();
    expect(plan.secrets).toEqual(['X_KEY']);
    expect(plan.optionalSecrets).toEqual(['X_EXTRA']);
    expect(plan.optionalPlain.map((i) => i.name)).toEqual(['X_REGION']);
  });

  it('opens Neon on a browser sign-in with the read-only header folded under Optional headers', async () => {
    const { write } = bridge();
    render(<AddMcpServer known={NEON} onClose={() => {}} onDone={() => {}} />);
    const dialog = await screen.findByRole('dialog');
    // Official right after the title, and who publishes it with a link to its repository.
    const title = within(dialog).getByRole('heading', { name: /^Connect Neon/ });
    expect(within(title).getByText('Official')).toBeTruthy();
    expect(within(dialog).getByText(/Published by Neon itself\./)).toBeTruthy();
    expect(
      within(dialog).getByRole('link', { name: 'github.com/neondatabase/mcp-server-neon' }),
    ).toHaveProperty('href', 'https://github.com/neondatabase/mcp-server-neon');
    expect(dialog.textContent).not.toContain('anyone can publish');
    // No raw Authorization header or read-only field up front.
    expect(within(dialog).getByRole('radio', { name: 'In the browser' })).toHaveProperty(
      'ariaChecked',
      'true',
    );
    expect(within(dialog).queryByLabelText('Authorization')).toBeNull();
    expect(within(dialog).queryByLabelText('x-read-only')).toBeNull();
    const fold = within(dialog).getByRole('button', { name: 'Optional headers (1)' });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(fold);
    expect(within(dialog).getByLabelText('x-read-only')).toHaveProperty('value', 'false');
    expect(
      within(dialog).getByText('Optional header to enable read-only mode for tool filtering.'),
    ).toBeTruthy();
    noUndefined();
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Connect' })).toHaveProperty('disabled', false),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        'mcp.add',
        expect.objectContaining({
          source: 'registry',
          registryName: 'com.neon/mcp',
          config: {
            transport: 'http',
            url: 'https://mcp.neon.tech/mcp',
            headers: { 'x-read-only': 'false' },
            secretHeaders: [],
            oauth: true,
          },
          secrets: {},
        }),
      ),
    );
  });

  it('asks for the key in its own field when you pick an API key, and needs it to connect', async () => {
    const { write } = bridge();
    render(<AddMcpServer known={NEON} onClose={() => {}} onDone={() => {}} />);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'With an API key' }));
    const key = within(dialog).getByLabelText('Authorization');
    expect(
      within(dialog).getByText('From the MCP Registry: Optional Bearer token with a Neon API key.'),
    ).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Connect' })).toHaveProperty('disabled', true);
    await userEvent.type(key, 'napi_1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        'mcp.add',
        expect.objectContaining({
          config: expect.objectContaining({
            secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
            oauth: false,
          }),
          secrets: { Authorization: 'napi_1' },
        }),
      ),
    );
  });

  it('says who publishes a third-party server and links its repository, or says it lists none', async () => {
    bridge();
    // A wrapper of Neon's server published by someone else: the engine tied it to Neon.
    const third: KnownServer = {
      ...NEON,
      registryName: 'io.github.someone/neon',
      origin: {
        official: false,
        service: 'Neon',
        publisher: 'someone on GitHub',
        gateway: false,
        basis: 'registry',
      },
      repository: 'https://github.com/someone/neon-mcp',
    };
    const { unmount } = render(<AddMcpServer known={third} onClose={() => {}} onDone={() => {}} />);
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading').textContent).toBe('Connect Neon');
    expect(dialog.textContent).toContain(
      'Runs through someone on GitHub, not Neon. Check its repository before you connect: github.com/someone/neon-mcp',
    );
    unmount();
    const { unmount: unmount2 } = render(
      <AddMcpServer known={{ ...third, repository: null }} onClose={() => {}} onDone={() => {}} />,
    );
    dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(
      'It lists no repository, so check who publishes it before you connect.',
    );
    expect(dialog.textContent).not.toMatch(/[;·]/);
    unmount2();
    // A server tied to no known service names only its publisher.
    render(
      <AddMcpServer
        known={{
          ...third,
          registryName: 'io.usefulapi/neon-crm',
          origin: {
            official: false,
            service: null,
            publisher: 'usefulapi.io',
            gateway: false,
            basis: 'registry',
          },
          repository: null,
        }}
        onClose={() => {}}
        onDone={() => {}}
      />,
    );
    dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Published by usefulapi.io. It lists no repository');
    expect(dialog.textContent).not.toContain('not Neon');
  });
});

describe('Add an MCP server (R3c-1)', () => {
  it('searches the registry first, and a pick fills the form you can still change', async () => {
    const { write } = bridge();
    render(<AddMcpServer onClose={() => {}} onDone={() => {}} />);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search the MCP Registry' }), 'resend');
    const results = await screen.findByRole('group', { name: 'Registry results' });
    const own = within(results).getByRole('button', { name: /^Use Resend/ });
    expect(within(own).getByText('Official')).toBeTruthy();
    await userEvent.click(own);
    expect(screen.getByLabelText('Name')).toHaveProperty('value', 'Resend');
    expect(screen.getByLabelText('Address')).toHaveProperty('value', 'https://mcp.resend.com/mcp');
    expect(screen.getByRole('radio', { name: 'In the browser' })).toHaveProperty('ariaChecked', 'true');
    await userEvent.clear(screen.getByLabelText('Name'));
    await userEvent.type(screen.getByLabelText('Name'), 'Mail');
    noUndefined();
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    const dialog = await screen.findByRole('dialog', { name: /^Connect Mail/ });
    expect(dialog.textContent).toContain('Published by Resend itself.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        'mcp.add',
        expect.objectContaining({
          displayName: 'Mail',
          source: 'registry',
          registryName: 'com.resend/mcp',
          config: { transport: 'http', url: 'https://mcp.resend.com/mcp', secretHeaders: [], oauth: true },
        }),
      ),
    );
  });

  it('adds custom headers in a table: a new row from the empty one, secrets masked, bad keys flagged', async () => {
    const { write } = bridge();
    render(<AddMcpServer onClose={() => {}} onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Docs');
    await userEvent.type(screen.getByLabelText('Address'), 'https://docs.example.test/mcp');
    expect(screen.queryByRole('group', { name: 'headers' })).toBeNull();
    await userEvent.click(screen.getByRole('switch', { name: 'Add custom headers' }));
    const table = screen.getByRole('group', { name: 'headers' });
    await userEvent.type(within(table).getByLabelText('header 1 key'), 'X-Team');
    await userEvent.type(within(table).getByLabelText('header 1 value'), 'web');
    // Typing in the empty row made a row, and a new empty row waits under it.
    await userEvent.type(within(table).getByLabelText('header 2 key'), 'x-team');
    expect(
      within(table)
        .getAllByRole('alert')
        .map((a) => a.textContent),
    ).toEqual(['X-Team is here twice', 'x-team is here twice']);
    expect(screen.getByRole('button', { name: 'Review…' })).toHaveProperty('disabled', true);
    await userEvent.clear(within(table).getByLabelText('header 2 key'));
    await userEvent.type(within(table).getByLabelText('header 2 key'), 'X-Api-Key');
    await userEvent.click(within(table).getByRole('switch', { name: 'header 2 is secret' }));
    expect(within(table).getByLabelText('header 2 value')).toHaveProperty('type', 'password');
    await userEvent.type(within(table).getByLabelText('header 2 value'), 'k_1');
    await userEvent.click(screen.getByRole('radio', { name: 'None' }));
    noUndefined();
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    // The key typed in the table is ready in its Keychain field.
    expect(await screen.findByLabelText('X-Api-Key')).toHaveProperty('value', 'k_1');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        'mcp.add',
        expect.objectContaining({
          source: 'manual',
          config: {
            transport: 'http',
            url: 'https://docs.example.test/mcp',
            headers: { 'X-Team': 'web' },
            secretHeaders: [{ name: 'X-Api-Key' }],
          },
          secrets: { 'X-Api-Key': 'k_1' },
        }),
      ),
    );
  });

  it('flags a value with no key, spaces in a key, and keeps variable names case-sensitive', () => {
    const r = (name: string, value = '') => ({ name, value, secret: false });
    expect(rowProblems([r('', 'v'), r('A B'), r('KEY'), r('key')], false)).toEqual([
      'Give it a name',
      'Names have no spaces',
      null,
      null,
    ]);
    expect(rowProblems([r('KEY'), r('key')], true)).toEqual(['KEY is here twice', 'key is here twice']);
  });
});

describe('the Official badge sits right after the name (R3c-1)', () => {
  it('is on the card’s name line, before the source and away from the actions', () => {
    render(
      <CatalogCard
        name="Neon"
        badge={<OfficialBadge service="Neon" />}
        source="com.neon/mcp"
        actions={<button type="button">Connect…</button>}
      />,
    );
    const heading = screen.getByRole('heading', { name: /Neon/ });
    const badge = within(heading).getByText('Official');
    expect(heading.textContent).toBe('NeonOfficialcom.neon/mcp');
    expect(badge.closest('[class*="acts"]')).toBeNull();
  });

  it('is never passed with a card’s status or actions in the app', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.tsx')) files.push(p);
      }
    };
    walk(join(__dirname, '../src'));
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const prop of ['status={', 'actions={']) {
        let at = text.indexOf(prop);
        while (at !== -1) {
          // The prop's value, to its closing brace.
          let depth = 0;
          let end = at + prop.length - 1;
          for (; end < text.length; end++) {
            if (text[end] === '{') depth++;
            else if (text[end] === '}' && --depth === 0) break;
          }
          if (/OfficialBadge|OriginLabel/.test(text.slice(at, end))) offenders.push(`${file}: ${prop}`);
          at = text.indexOf(prop, end);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
