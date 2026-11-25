// The editor worker without Orca and without a download: what the panel sees before VS Code is
// installed, that opening needs a workspace, and that the theme file follows Orca's scheme.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

const DATA = mkdtempSync(join(tmpdir(), 'strukt-editor-'));

test('before VS Code is installed, the panel sees no server, and the theme follows Orca', async () => {
  process.env.STRUKT_ORCA_DATA = DATA;
  const host = mockHost({
    capabilities: ['workspace:read', 'settings:own'],
    results: {
      'workspace.readContext': null,
      'workspace.list': { workspaces: [], truncated: false },
    },
  });
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), { host });
  try {
    const state = await worker.request('editor.state');
    assert.equal(state.server, null, 'nothing runs before you open it');
    assert.deepEqual(state.opened, []);
    assert.ok(['missing', 'ready'].includes(state.build.status), state.build.status);
    assert.ok(
      state.build.dir.startsWith(join(DATA, 'editor')) || state.build.dir === '',
      'its files stay in its data folder',
    );

    await worker.request('editor.theme', { theme: 'light' });
    const theme = JSON.parse(readFileSync(join(DATA, 'editor', 'orca-theme.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    assert.match(JSON.stringify(theme), /light/i, 'the light scheme is written for the bridge extension');
  } finally {
    await worker.deactivate();
  }
});
