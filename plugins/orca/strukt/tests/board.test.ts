// The board's file goes in a repo Strukt follows, never a plain folder such as the home folder, and
// the Workspaces tab leaves out projects hidden in Orca.
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

const base = mkdtempSync(join(tmpdir(), 'sb-'));
const DATA = join(base, 'data');
const home = join(base, 'home');
const repo = join(base, 'repo');
const hiddenRepo = join(base, 'hidden');
for (const d of [home, repo, hiddenRepo]) mkdirSync(d, { recursive: true });

test('The board opens in a repo, and hidden projects stay off the Workspaces tab', async () => {
  const host = mockHost({
    capabilities: [
      'workspace:read',
      'workspace:write',
      'workspace:create',
      'agent:read',
      'agent:launch',
      'terminal:send',
      'notifications:show',
      'storage:own',
      'settings:own',
    ],
    settings: { featureMemory: false },
    results: {
      'project.list': {
        projects: [
          { id: 'p-home', name: '~', kind: 'folder', hostId: 'local', path: home },
          { id: 'p-repo', name: 'acme-shop', kind: 'git', hostId: 'local', path: repo },
          { id: 'p-hidden', name: 'old-app', kind: 'git', hostId: 'local', path: hiddenRepo, hidden: true },
        ],
        truncated: false,
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'w-home',
            kind: 'folder',
            name: '~',
            projectId: 'p-home',
            path: home,
            branch: '',
            hostId: 'local',
          },
          {
            id: 'w-hidden',
            kind: 'worktree',
            name: 'old-branch',
            projectId: 'p-hidden',
            path: hiddenRepo,
            branch: 'old-branch',
            hostId: 'local',
          },
          {
            id: 'w-repo',
            kind: 'worktree',
            name: 'show-cart-badges',
            projectId: 'p-repo',
            path: repo,
            branch: 'show-cart-badges',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      // Nothing in focus: the board picks a workspace itself.
      'workspace.readContext': () => ({}),
      'editor.open': { opened: true },
      'statusBar.update': { ok: true },
    },
  });
  process.env.STRUKT_ORCA_DATA = DATA;
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), {
    host,
    events: ['agent.status.changed', 'workspace.created', 'workspace.removed'],
    commands: ['strukt.openBoard', 'strukt.startNext', 'strukt.toggleQueue'],
    hooks: ['agent.launch.before', 'workspace.create.after'],
  });
  try {
    const res = await worker.request('board.open', {});
    assert.equal(res.message, 'Opened the Strukt board.');
    const open = host.callsOf('editor.open')[0] as { workspaceId: string };
    assert.equal(open.workspaceId, 'w-repo');
    assert.ok(existsSync(join(repo, '.strukt', 'local', 'Strukt.strukt-board')));
    assert.ok(!existsSync(join(home, '.strukt')), 'nothing is written in the home folder');

    const view = await worker.request('board.view');
    const ids = view.unfollowed.map((w: { workspaceId: string }) => w.workspaceId);
    assert.ok(!ids.includes('w-hidden'), 'a hidden project stays hidden');
    assert.ok(ids.includes('w-repo'));
  } finally {
    await worker.deactivate();
  }
});
