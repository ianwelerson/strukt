import { createDaemonClient } from '@strukt/api';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, createLatch } from '@strukt/providers/testing';
import { createLogger } from '@strukt/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';
import {
  claudeAuthFrom,
  claudeSmallIn,
  createProviders,
  experimentalProviders,
  syncClaudeAccounts,
} from './providers';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;

afterEach(async () => {
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-dmn-ai-'));
  dirs.push(dir);
  return dir;
};

describe('AI sessions in the daemon', () => {
  it('keeps a turn running when the app disconnects, and the next window catches up', async () => {
    const requirement = createLatch();
    const fake = createFakeProvider({
      id: 'claude',
      script: async function* ({ message }) {
        await requirement.wait;
        yield { type: 'text', text: `finished ${message.text}` };
      },
    });
    const providers = new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Fake', auth: 'none', tested: true },
      fake,
    );
    const started = await runDaemon({ home: temp(), log, providers });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const folder = temp();
    const project = daemon.core.projects.create({ repoPath: folder, name: 'web' });
    const space = daemon.core.spaces.create({
      projectId: project.id,
      title: 'T',
      branch: 'b',
      base: 'main',
      worktreePath: folder,
    });

    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    await app.api.ai.send.mutate({ spaceId: space.id, text: 'the job' });
    await app.close(); // The app quits mid-turn.
    expect(daemon.core.hasActiveWork()).toBe(true);
    requirement.open();

    const again = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    let timeline = await again.api.ai.timeline.query({ spaceId: space.id });
    for (let i = 0; i < 100 && timeline.live.status !== 'idle'; i++) {
      await new Promise((r) => setTimeout(r, 10));
      timeline = await again.api.ai.timeline.query({ spaceId: space.id });
    }
    expect(timeline.entries.map((e) => e.text)).toEqual(['the job', 'finished the job']);
    await again.close();
  });
});

describe('providers', () => {
  it('uses Claude by default and the fake with STRUKT_FAKE_AGENT', () => {
    expect(createProviders({ env: {} }).get('agent').displayName).toBe('Claude');
    expect(createProviders({ env: {} }).get('small_model').model).toBe('claude-haiku-5-5');
    expect(createProviders({ env: { STRUKT_FAKE_AGENT: '1' } }).get('agent').displayName).toBe('Fake Claude');
  });

  it('ships the text generators, Jira, GitLab and Codex as experimental, and never the sample one (ADR 0034)', () => {
    const registry = createProviders({ env: {} });
    const defs = experimentalProviders({
      secrets: memorySecretStore(),
      registry,
      generatorConfig: () => ({}),
    });
    expect(defs.map((d) => [d.manifest.kind, d.manifest.id, d.manifest.stability, d.manifest.agent])).toEqual(
      [
        ...['openai', 'openrouter', 'ollama', 'lm-studio', 'openai-compatible'].map((id) => [
          'small_model',
          id,
          'experimental',
          undefined,
        ]),
        ['tracker', 'jira', 'experimental', undefined],
        ['code_host', 'gitlab', 'experimental', undefined],
        // D25: Codex, off until you turn it on, with its capabilities for its card.
        ['agent', 'codex', 'experimental', undefined],
      ],
    );
    expect(defs.at(-1)?.capabilities).toMatchObject({ sandbox: true, permissionCallback: true });
    // Off by default: building the list builds no provider, and Jira is never tested.
    expect(defs.find((d) => d.manifest.id === 'jira')!.manifest.tested).toBe(false);
    // GitLab says what it can't do, and is never tested.
    const gitlab = defs.find((d) => d.manifest.id === 'gitlab')!;
    expect(gitlab.manifest.tested).toBe(false);
    expect(gitlab.gaps).toContain('Doesn’t create repos');
    // A failed generator call goes to Claude's small model.
    expect(claudeSmallIn(registry)?.id).toBe('claude-small');
    for (const env of [{}, { STRUKT_FAKE_AGENT: '1' }, { STRUKT_DEMO: '1' }]) {
      const registry = createProviders({ env });
      expect(registry.manifests().filter((m) => m.stability === 'experimental')).toEqual([]);
      expect(registry.list('agent').map((m) => m.id)).toEqual(['claude']);
    }
  });

  it('registers each connected Claude account as a provider of its own, and drops removed ones (D22.3)', () => {
    const registry = createProviders({ env: {} });
    const folders: string[] = [];
    const setup = {
      secrets: { get: async () => undefined },
      folder: (id: string) => (folders.push(id), `/data/agents/claude/${id}`),
      env: {},
    };
    syncClaudeAccounts(
      registry,
      [
        { id: 'work', name: 'Work', auth: 'api_key' },
        { id: 'side', name: 'Side', auth: 'claude_cli' },
      ],
      setup,
    );
    expect(registry.list('agent').map((m) => [m.id, m.displayName])).toEqual([
      ['claude', 'Claude'],
      ['claude:work', 'Claude (Work)'],
      ['claude:side', 'Claude (Side)'],
    ]);
    expect(folders).toEqual(['work', 'side']);
    // The main Claude stays the default.
    expect(registry.get('agent').id).toBe('claude');
    syncClaudeAccounts(registry, [{ id: 'side', name: 'Side', auth: 'claude_cli' }], setup);
    expect(registry.list('agent').map((m) => m.id)).toEqual(['claude', 'claude:side']);
    // With the fake agent, accounts are fakes too: nothing reaches a real account.
    const fake = createProviders({ env: { STRUKT_FAKE_AGENT: '1' } });
    syncClaudeAccounts(fake, [{ id: 'work', name: 'Work', auth: 'api_key' }], {
      ...setup,
      env: { STRUKT_FAKE_AGENT: '1' },
    });
    expect(fake.get('agent', 'claude:work').displayName).toBe('Claude (Work)');
    expect(fake.get('agent', 'claude:work').takeOverCommand).toBeUndefined();
  });

  it('reads Bedrock or Vertex from the environment', () => {
    expect(claudeAuthFrom({})).toEqual({ kind: 'api_key' });
    expect(claudeAuthFrom({ CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'eu-west-1' })).toEqual({
      kind: 'bedrock',
      region: 'eu-west-1',
    });
    expect(
      claudeAuthFrom({ CLAUDE_CODE_USE_BEDROCK: '1', STRUKT_BEDROCK_MODEL_PREFIX: 'us.anthropic.' }),
    ).toEqual({ kind: 'bedrock', region: 'us-east-1', modelPrefix: 'us.anthropic.' });
    expect(claudeAuthFrom({ CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_VERTEX_PROJECT_ID: 'p' })).toEqual({
      kind: 'vertex',
      projectId: 'p',
      region: 'global',
    });
  });
});
