/** D26.6 and D26.5: local ACP commands as experimental integrations, and their sign-ins. */
import { openDatabase, type Database } from '@strukt/db';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, createSampleExperimentalAgent } from '@strukt/providers/testing';
import { StruktError } from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { acpAgentId, acpAgentSecret, type AcpHooks, type LocalAcpAgentConfig } from '../src/acpAgents';
import { createCore, type Core } from '../src/index';

let database: Database;
let core: Core | undefined;
afterEach(async () => {
  await core?.shutdown();
  core = undefined;
  database?.close();
});

function setup() {
  database = openDatabase({ file: ':memory:' });
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
    createFakeProvider({ id: 'claude', displayName: 'Claude' }),
  );
  const secrets = memorySecretStore();
  const calls: string[] = [];
  const hooks: AcpHooks = {
    define: (id, agent) =>
      createSampleExperimentalAgent({
        id,
        displayName: agent.name,
        capabilities: { sandbox: true, ownCommands: true, mcp: true, skills: true, fork: true },
      }),
    validate: (agent: LocalAcpAgentConfig) => {
      if (agent.command.includes('missing'))
        throw new StruktError('NOT_FOUND', `There is no program at ${agent.command}.`);
      return { command: agent.command.startsWith('/') ? agent.command : `/usr/local/bin/${agent.command}` };
    },
    check: async (id) => ({
      id,
      ok: true,
      agent: { name: 'My agent', version: '1.2.3' },
      protocolVersion: 1,
      authMethods: [{ id: 'login', name: 'Sign in', description: null, terminal: true }],
      problem: null,
    }),
    signIn: async (id, agent, methodId) => {
      calls.push(`${id}:${methodId}`);
      return { command: `${agent.command} ${methodId}` };
    },
  };
  core = createCore(database, { providers: registry, ai: { registry }, secrets, acp: hooks });
  return { registry, secrets, calls };
}

const ADD = { name: 'My agent', command: 'my-agent', args: ['acp'], stateDir: '~/.my-agent' };

describe('local ACP commands', () => {
  it('names an agent from its name', () => {
    expect(acpAgentId('My Agent!')).toBe('acp-my-agent');
    expect(acpAgentId('###')).toBe('acp-agent');
  });

  it('adds one only after you confirm, off, with its full path and its key in the Keychain', async () => {
    const { registry, secrets } = setup();
    await expect(core!.acpAgents.add(ADD)).rejects.toThrow(/Confirm first/);
    await expect(core!.acpAgents.add({ ...ADD, key: 'k-12345678', confirmed: true })).rejects.toThrow(
      /variable/,
    );
    const { id } = await core!.acpAgents.add({
      ...ADD,
      keyEnv: 'MY_KEY',
      key: 'k-12345678',
      confirmed: true,
    });
    expect(id).toBe('acp-my-agent');
    expect(core!.settings.get()['experimental.acpAgents']).toEqual({
      'acp-my-agent': {
        name: 'My agent',
        command: '/usr/local/bin/my-agent',
        args: ['acp'],
        stateDir: '~/.my-agent',
        keyEnv: 'MY_KEY',
      },
    });
    expect(await secrets.get(acpAgentSecret(id))).toBe('k-12345678');
    // The key never lands in settings.
    expect(JSON.stringify(core!.settings.get())).not.toContain('k-12345678');
    const card = core!.experimental.list().integrations.find((i) => i.id === id)!;
    expect(card).toMatchObject({
      on: false,
      displayName: 'My agent',
      local: { command: '/usr/local/bin/my-agent', args: ['acp'], stateDir: '~/.my-agent', keyEnv: 'MY_KEY' },
    });
    expect(card.gaps).toContain('May run commands itself, not through Strukt');
    expect(registry.find('agent', id)).toBeUndefined();
  });

  it('refuses a missing program and a name already taken', async () => {
    setup();
    await expect(core!.acpAgents.add({ ...ADD, command: '/opt/missing', confirmed: true })).rejects.toThrow(
      /no program/,
    );
    await core!.acpAgents.add({ ...ADD, confirmed: true });
    await expect(core!.acpAgents.add({ ...ADD, name: 'my agent', confirmed: true })).rejects.toThrow(
      /already added/,
    );
  });

  it('turns on like any experimental agent, and removing it turns it off and forgets its key', async () => {
    const { registry, secrets } = setup();
    const { id } = await core!.acpAgents.add({ ...ADD, keyEnv: 'K', key: 'k-12345678', confirmed: true });
    core!.experimental.set({ providerId: id, on: true, confirmed: true });
    expect(registry.find('agent', id)).toBeDefined();
    expect(core!.ai.providers().map((p) => p.id)).toContain(id);
    await core!.acpAgents.remove({ id });
    expect(registry.find('agent', id)).toBeUndefined();
    expect(core!.settings.get()['experimental.acpAgents']).toEqual({});
    expect(core!.settings.get()['experimental.providers']).toEqual({});
    expect(await secrets.get(acpAgentSecret(id))).toBeUndefined();
    expect(core!.experimental.list().integrations).toEqual([]);
  });

  it('checks it and opens its terminal sign-in only after you confirm', async () => {
    const { calls } = setup();
    const { id } = await core!.acpAgents.add({ ...ADD, confirmed: true });
    expect(await core!.acpAgents.check({ id })).toMatchObject({ ok: true, agent: { version: '1.2.3' } });
    await expect(core!.acpAgents.signIn({ id, methodId: 'login' })).rejects.toThrow(
      /outside Strukt’s sandbox/,
    );
    expect(calls).toEqual([]);
    expect(await core!.acpAgents.signIn({ id, methodId: 'login', confirmed: true })).toEqual({
      id,
      command: '/usr/local/bin/my-agent login',
    });
    expect(calls).toEqual([`${id}:login`]);
  });
});
