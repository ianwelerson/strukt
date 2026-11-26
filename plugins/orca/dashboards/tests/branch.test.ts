// A committed dashboard can be changed in its own workspace, reviewed like code (ADR 0032): the
// worker says when the file is committed, and Change in a new workspace makes a worktree
// workspace, writes the dashboard there as the tab has it, and opens it.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

const FIXTURE = new URL('../../testing/acme-shop', import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), 'sd-branch-'));
const DATA = join(tmp, 'data');
const ROOT = join(tmp, 'acme-shop');
const TREE = join(tmp, 'worktrees', 'dashboard-ops');
cpSync(FIXTURE, ROOT, { recursive: true });
mkdirSync(TREE, { recursive: true });
const git = (...a: string[]) => execFileSync('git', ['-C', ROOT, ...a], { stdio: 'ignore' });
git('init', '-q', '-b', 'main');
git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '.');
git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init');

test('a committed dashboard changes in a new workspace', async () => {
  const host = mockHost({
    capabilities: ['workspace:read', 'workspace:write', 'workspace:create', 'storage:own', 'secrets:own'],
    results: {
      'project.list': {
        projects: [{ id: 'acme', name: 'acme-shop', kind: 'git', hostId: 'local', path: ROOT }],
        truncated: false,
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-main',
            kind: 'folder',
            name: 'acme-shop',
            projectId: 'acme',
            path: ROOT,
            branch: 'main',
            hostId: 'local',
          },
          {
            id: 'ws-new',
            kind: 'worktree',
            name: 'dashboard-ops',
            projectId: 'acme',
            path: TREE,
            branch: 'dashboard-ops',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'workspace.create': { workspaceId: 'ws-new' },
      'workspace.open': { opened: true },
      'editor.open': { opened: true },
    },
  });
  process.env.STRUKT_ORCA_DATA = DATA;
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), { host });
  // The repo's server is new to this Mac: it runs only after you read its command and allow it.
  await worker.request('conn.check', { projectId: 'acme', id: 'acme-ops', allow: true });
  try {
    const file = '.strukt/dashboards/ops.json';
    assert.deepEqual(
      await worker.request('dash.committed', { projectId: 'acme', file, workspaceId: 'ws-main' }),
      {
        committed: true,
        mainFolder: true,
      },
    );
    assert.equal(
      (await worker.request('dash.committed', { projectId: 'acme', file, workspaceId: 'ws-new' })).mainFolder,
      false,
      'a worktree workspace is already its own branch',
    );
    const text = readFileSync(join(ROOT, file), 'utf8').replace(
      /"title": "[^"]*"/,
      '"title": "Ops, reworked"',
    );
    const r = await worker.request('dash.branch', { projectId: 'acme', file, text, workspaceId: 'ws-main' });
    assert.deepEqual(r, { workspaceId: 'ws-new', name: 'dashboard-ops' });
    const made = host.callsOf('workspace.create')[0] as { name: string; baseBranch?: string };
    assert.equal(made.name, 'dashboard-ops');
    assert.equal(made.baseBranch, 'main', 'it branches from the branch you were on');
    assert.match(
      readFileSync(join(TREE, file), 'utf8'),
      /Ops, reworked/,
      'the new workspace has the tab’s version',
    );
    assert.ok(!/Ops, reworked/.test(readFileSync(join(ROOT, file), 'utf8')), 'the main folder is untouched');
    assert.ok(
      host.callsOf('editor.open').some((c) => (c as { workspaceId: string }).workspaceId === 'ws-new'),
    );
  } finally {
    await worker.deactivate();
  }
});
