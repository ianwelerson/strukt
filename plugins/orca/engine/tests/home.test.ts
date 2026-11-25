// Home for an Orca bot: the bot reads a snapshot at once, and asking Strukt to queue work raises a
// card that waits for your yes (no is a no, and nothing is added). Through the real MCP server.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { assert, mockHost, mountWorker, test } from 'orca/testing';

const base = mkdtempSync(join(tmpdir(), 'so-home-'));
const DATA = join(base, 'data');
const repo = join(base, 'repo');
mkdirSync(repo, { recursive: true });
const SERVER = new URL('../mcp/home-mcp.mjs', import.meta.url).pathname;

/** The bot's side: one MCP server over stdio, as Orca runs it. */
function bot(socket: string) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, STRUKT_ENGINE_SOCKET: socket } });
  const waiting = new Map<number, (v: unknown) => void>();
  createInterface({ input: child.stdout }).on('line', (l) => {
    const m = JSON.parse(l) as { id: number; result: unknown };
    waiting.get(m.id)?.(m.result);
  });
  let n = 0;
  const rpc = (method: string, params: unknown) =>
    new Promise<unknown>((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    ((await rpc('tools/call', { name, arguments: args })) as { content: { text: string }[] }).content[0]!
      .text;
  return { rpc, call, stop: () => child.kill() };
}

test('a bot reads Strukt, and what it asks Strukt to do waits for your yes', async () => {
  const host = mockHost({
    capabilities: [
      'workspace:read',
      'workspace:write',
      'notifications:show',
      'storage:own',
      'settings:own',
      'secrets:own',
    ],
    settings: { featureMemory: false },
    results: {
      'project.list': {
        projects: [{ id: 'p1', name: 'shop', kind: 'git', hostId: 'local', path: repo }],
        truncated: false,
      },
      'workspace.list': { workspaces: [], truncated: false },
      'notifications.show': { shown: true },
    },
  });
  process.env.STRUKT_ORCA_DATA = DATA;
  const worker = await mountWorker(await import('../dist/worker.mjs' as string), { host });
  const b = bot(join(DATA, 'engine', 'engine.sock'));
  try {
    const tools = (await b.rpc('tools/list', {})) as { tools: { name: string }[] };
    assert.deepEqual(
      tools.tools.map((t) => t.name),
      [
        'strukt_snapshot',
        'queue_list',
        'needs_you',
        'memory_status',
        'queue_add',
        'start_now',
        'set_queue_paused',
      ],
    );
    assert.match(await b.call('strukt_snapshot'), /"queue": \[\]/);

    // The bot asks to queue work: a card waits, and No adds nothing.
    const declined = b.call('queue_add', { title: 'Fix the cart total', project: 'shop' });
    const card = async () => {
      for (let i = 0; i < 50; i++) {
        const n = (await worker.request('space.current')).needsYou.find((x) => x.kind === 'confirm');
        if (n) return n;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('no card');
    };
    const first = await card();
    assert.equal(first.title, 'Add to the queue?');
    await worker.request('space.answer', { id: first.id, answer: 'no' });
    assert.match(await declined, /not now/);
    assert.equal((await worker.request('queue.list')).rows.length, 0);

    // Yes adds it.
    const accepted = b.call('queue_add', { title: 'Fix the cart total', project: 'shop' });
    await worker.request('space.answer', { id: (await card()).id, answer: 'yes' });
    assert.match(await accepted, /Added to the queue/);
    assert.equal((await worker.request('queue.list')).rows[0]?.title, 'Fix the cart total');
    assert.match(await b.call('queue_add', { title: 'x', project: 'nope' }), /no project called nope/);
  } finally {
    b.stop();
    await worker.deactivate();
  }
});
