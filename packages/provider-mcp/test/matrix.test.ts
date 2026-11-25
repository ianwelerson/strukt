/**
 * The representative matrix (WS3, brief 5.7), on fakes: each server connects with the sign-in it
 * really uses, waits for that sign-in first, then gets a profile, a tool a chat would use and
 * data a dashboard would read. Evidence status of every row: verified with mocks. No real service.
 */
import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { serverState } from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpHost, KeychainOAuthProvider } from '../src/index';
import { memoryConnector } from '../src/testing';
import { MATRIX, matrixFactory, matrixKey, type MatrixCall, type MatrixServer } from './matrix/servers';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

function setup(s: MatrixServer) {
  const database = openDatabase({ file: ':memory:' });
  const secrets = memorySecretStore();
  const calls: MatrixCall[] = [];
  const host = createMcpHost(database, {
    secrets,
    connector: memoryConnector({ [matrixKey(s)]: matrixFactory(s, calls) }),
  });
  closers.push(async () => {
    await host.close();
    database.close();
  });
  return { host, secrets, calls };
}

/** What the server's fix asks for before it has its sign-in. */
const FIX_FOR: Record<MatrixServer['signIn']['kind'], string> = {
  oauth: 'sign-in',
  header: 'secret',
  env: 'secret',
};

describe.each(MATRIX.map((s) => [s.service, s] as const))('%s', (_name, s) => {
  it('connects with its own sign-in, then gives a profile, a chat tool and dashboard data', async () => {
    const { host, secrets, calls } = setup(s);
    const needsSecret = Boolean(s.secret);

    // 1. Connect without its sign-in: it waits for exactly that, and agents don't get it.
    const added = await host.add({ displayName: s.name, config: s.config, confirmed: true });
    if (needsSecret) {
      expect(added.status, 'waits for its sign-in').toBe('needs_auth');
      expect(serverState(added).fix?.kind).toBe(FIX_FOR[s.signIn.kind]);
      expect(host.agentServers()).toEqual({});
    }

    // 2. Sign in the way this server does: a key in a variable, a token header, or OAuth.
    if (s.signIn.kind === 'env' && s.secret)
      await host.setSecret({ id: added.id, name: s.signIn.variable, value: s.secret });
    if (s.signIn.kind === 'header')
      await host.setSecret({ id: added.id, name: s.signIn.header, value: s.secret });
    if (s.signIn.kind === 'oauth') {
      const provider = new KeychainOAuthProvider({ serverId: added.id, secrets });
      await provider.saveTokens({ access_token: s.secret, token_type: 'Bearer', expires_in: 3600 });
      await host.check({ id: added.id });
    }
    expect(host.get(added.id).status, 'connected').toBe('connected');

    // 3. Its profile: category and operations from its tools, its sign-in type.
    const profile = await host.profile({ id: added.id });
    expect(profile.category).toBe(s.category);
    expect(profile.operations.map((o) => o.id)).toEqual(expect.arrayContaining(s.operations));
    expect(profile.signIn.kind).toBe(needsSecret ? s.signIn.kind : 'none');
    expect(profile.counts.tools).toBe(s.tools.length);
    expect(JSON.stringify(profile)).not.toContain(s.secret || '\u0000');

    // 4. A chat: the agent gets the server, its secret as a Keychain name, and is told what
    // only reads and what asks first. The tool it would call answers.
    const specs = host.agentServers();
    expect(Object.keys(specs)).toEqual([added.id]);
    if (needsSecret) expect(JSON.stringify(specs)).not.toContain(s.secret);
    const told = host.agentInstructions();
    for (const w of [...profile.writes, ...profile.lookups])
      expect(told).toMatch(
        new RegExp(`ask first: [^\\n]*mcp__${added.id}__${w.name.replace(/[-]/g, '\\-')}`),
      );
    if (s.chatTool) {
      expect(told).toContain(`mcp__${added.id}__${s.chatTool}`);
      const r = await host.call(added.id, s.chatTool, {});
      expect(JSON.parse(r.text)).toMatchObject({ server: s.id, tool: s.chatTool });
    }

    // 5. A dashboard: the profile offers it, and reading it gives rows.
    const ref = 'tool' in s.dashboardRead ? s.dashboardRead.tool : s.dashboardRead.resource;
    expect(profile.dashboard.map((d) => d.ref)).toContain(ref);
    if ('tool' in s.dashboardRead) {
      const r = await host.call(added.id, s.dashboardRead.tool, {});
      expect(JSON.parse(r.text).rows).toEqual([{ id: 1 }]);
    } else {
      const r = await host.readResource(added.id, s.dashboardRead.resource);
      expect(r.structured ?? r.text).toBeTruthy();
    }
    // Nothing wrote: only the reads above were called.
    for (const c of calls) expect(profile.writes.map((w) => w.name)).not.toContain(c.tool);
  });
});
