/**
 * The daemon's wiring of MCP servers into chats (WS3's rule, brief 8.1): Home's session gets the
 * app-wide servers only, a space's session gets its project's servers too, and both are told what
 * each server's tools do from its profile (reads, and changes that ask first). On the fake agent
 * and in-memory servers: no tokens, no network.
 */
import { createDaemonClient, type DaemonClient } from '@strukt/api';
import { fakeToolsServer, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, type FakeProvider } from '@strukt/providers/testing';
import { createLogger } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;
let app: DaemonClient | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-dmn-home-mcp-'));
  dirs.push(dir);
  return dir;
};

const statusServer = fakeToolsServer([
  { name: 'list_monitors', annotations: { readOnlyHint: true }, answer: () => '{"monitors":[]}' },
  { name: 'pause_monitor', annotations: { destructiveHint: true }, answer: () => 'paused' },
]);
const deployServer = fakeToolsServer([
  { name: 'list_deploys', annotations: { readOnlyHint: true }, answer: () => '{"deploys":[]}' },
  { name: 'rollback', annotations: { destructiveHint: true }, answer: () => 'rolled back' },
]);

async function start(): Promise<{ fake: FakeProvider; projectId: string; folder: string }> {
  const fake = createFakeProvider({ id: 'claude', capabilities: { mcp: true } });
  const providers = new ProviderRegistry().register(
    { kind: 'agent', id: 'claude', displayName: 'Fake', auth: 'none', tested: true },
    fake,
  );
  const started = await runDaemon({
    home: temp(),
    log,
    providers,
    secrets: memorySecretStore(),
    agentSandbox: false,
    governor: false,
    mcpConnector: memoryConnector({ 'status-mcp': statusServer, 'deploy-mcp': deployServer }),
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
  app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
  const folder = temp();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
  const project = daemon.core.projects.create({ repoPath: folder, name: 'web' });
  // One server for every project (app-wide), one for this project only.
  await app.api.mcp.add.mutate({
    id: 'status',
    displayName: 'Status',
    config: { transport: 'stdio', command: 'npx', args: ['-y', 'status-mcp'] },
    confirmed: true,
  });
  await app.api.mcp.add.mutate({
    id: 'deploy',
    displayName: 'Deploys',
    config: { transport: 'stdio', command: 'npx', args: ['-y', 'deploy-mcp'] },
    confirmed: true,
    projectId: project.id,
  });
  return { fake, projectId: project.id, folder };
}

async function homeSession(fake: FakeProvider) {
  await app!.api.home.send.mutate({ text: 'hello' });
  for (let i = 0; i < 300; i++) {
    const s = fake.started.find((o) => o.env?.STRUKT_PROCESS === 'home');
    if (s) return s;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("Home's session never started");
}

describe("MCP servers in Home's and a space's sessions", () => {
  it('gives Home the app-wide servers only, with their profile in its instructions', async () => {
    const { fake } = await start();
    const s = await homeSession(fake);
    expect(Object.keys(s.mcpServers ?? {})).toEqual(['status']);
    expect(s.instructions).toContain('MCP servers in this session.');
    expect(s.instructions).toContain('- Only read: mcp__status__list_monitors.');
    expect(s.instructions).toContain('- Change things and ask first: mcp__status__pause_monitor.');
    // The project's server, and its tools, never reach Home.
    expect(s.instructions).not.toContain('mcp__deploy__');
    // Strukt's own tools are the only host tools, and Home has no files, shell or web.
    expect(s.hostTools).toMatchObject({ server: 'strukt', only: true });
  });

  it("gives a space its project's servers too, with every server's profile in its instructions", async () => {
    const { fake, projectId, folder } = await start();
    const space = daemon!.core.spaces.create({
      projectId,
      title: 'T',
      branch: 'b',
      base: 'main',
      worktreePath: folder,
    });
    await app!.api.ai.send.mutate({ spaceId: space.id, text: 'hello' });
    const s = fake.started.find((o) => o.cwd === folder)!;
    expect(Object.keys(s.mcpServers ?? {}).sort()).toEqual(['deploy', 'status']);
    expect(s.instructions).toContain('MCP servers in this session.');
    expect(s.instructions).toContain('- Only read: mcp__deploy__list_deploys.');
    expect(s.instructions).toContain('- Change things and ask first: mcp__deploy__rollback.');
    expect(s.instructions).toContain('- Only read: mcp__status__list_monitors.');
  });

  it("gives the project's chat its project's servers, like its spaces", async () => {
    const { fake, projectId } = await start();
    await app!.api.projectChat.send.mutate({ projectId, text: 'hello' });
    let s;
    for (let i = 0; i < 300 && !s; i++) {
      s = fake.started.find((o) => o.env?.STRUKT_PROCESS === 'project-chat');
      if (!s) await new Promise((r) => setTimeout(r, 10));
    }
    expect(Object.keys(s?.mcpServers ?? {}).sort()).toEqual(['deploy', 'status']);
    expect(s?.instructions).toContain('mcp__deploy__rollback');
  });
});
