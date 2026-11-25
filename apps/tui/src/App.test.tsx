import { createDaemonClient } from '@strukt/api/client';
import { startTestDaemon, type TestDaemon } from '@strukt/api/testing';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import { daemonFrom, followDaemon, type Daemon } from './daemon';
import type { ViewId } from './keymap';

let d: TestDaemon;
let daemon: Daemon;
let app: ReturnType<typeof render> | undefined;

beforeEach(async () => {
  d = await startTestDaemon();
  daemon = daemonFrom(d.client());
});
afterEach(async () => {
  app?.unmount();
  app = undefined;
  await d.close();
});

const ENTER = '\r';
const ESC = '\u001B';
const tick = () => new Promise((r) => setTimeout(r, 30));

// A deadline, not a count of ticks: in a full parallel run a reload can take a few seconds.
async function until(check: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await tick();
  }
  if (check()) return;
  throw new Error(`Timed out waiting for ${what}. Last frame:\n${app?.lastFrame()}`);
}
const frame = () => app?.lastFrame() ?? '';
const shows = (text: string) => until(() => frame().includes(text), text);

async function press(...keys: string[]) {
  for (const k of keys) {
    app!.stdin.write(k);
    await tick();
  }
}

async function open(view: ViewId) {
  app = render(<App daemon={daemon} initialView={view} />);
  await until(() => !frame().includes('Loading'), `${view} to load`);
}

function seed() {
  const project = d.core.projects.create({ repoPath: '/code/web', name: 'web' });
  const space = d.core.spaces.create({
    projectId: project.id,
    title: 'Fix login',
    branch: 'fix-login',
    base: 'main',
  });
  return { project, space };
}

describe('terminal dashboard', () => {
  it('shows spaces by state and archives one after you confirm', async () => {
    const { space } = seed();
    await open('spaces');
    await shows('Fix login');
    expect(frame()).toContain('fix-login');
    await press('a');
    await shows('Archive');
    await shows('Press y to do it');
    expect(d.core.spaces.get(space.id)?.status).not.toBe('archived');
    await press('y');
    await until(() => d.core.spaces.get(space.id)?.status === 'archived', 'the archive');
    await shows('Done: Archive a space.');
    await shows('ARCHIVED');
    await press('.');
    await shows('status: archived');
  });

  it('cancels a confirmation with n and changes nothing', async () => {
    const { space } = seed();
    await open('spaces');
    await shows('Fix login');
    await press('a');
    await shows('Press y to do it');
    await press('n');
    await until(() => !frame().includes('Press y'), 'the confirmation to close');
    expect(d.core.spaces.get(space.id)?.status).not.toBe('archived');
  });

  it('keeps never-tier actions yours: a stray y does nothing, Enter does it', async () => {
    const { space } = seed();
    const card = d.core.inbox.add({ kind: 'question', spaceId: space.id, title: 'Which database?' });
    await open('inbox');
    await shows('Which database?');
    await press('x');
    await shows('Only you can do this');
    await press('y');
    expect(d.core.inbox.list({}).map((c) => c.id)).toContain(card.id);
    await press(ENTER);
    await until(() => !d.core.inbox.list({}).some((c) => c.id === card.id), 'the dismiss');
  });

  it('asks for what an action needs in a form, then confirms', async () => {
    const project = d.core.projects.create({ repoPath: '/code/web', name: 'web' });
    await open('work');
    await shows('UP NEXT');
    await press('a');
    await shows('title:');
    await press(...'Dark mode');
    await press('\t');
    await press(...project.id);
    await press(ENTER);
    await shows('Press y to do it');
    expect(frame()).toContain('Dark mode');
    await press('y');
    await until(() => d.core.queue.list({}).some((q) => q.title === 'Dark mode'), 'the brief');
    await shows('Dark mode');
  });

  it('opens a group with its first key and runs the second', async () => {
    seed();
    await open('spaces');
    await shows('Fix login');
    await press('x');
    await shows('Run command:');
    await press('s');
    await shows('Press y to do it');
    await press(ESC);
  });

  it('runs any command from the palette and shows the result', async () => {
    seed();
    await open('home');
    await press(':');
    await press(...'list projects');
    await shows('strukt projects list');
    await press(ENTER);
    await shows('/code/web');
    await press(ESC);
    await until(() => !frame().includes('j k scroll'), 'the detail to close');
  });

  it('lists every key of a view with ?', async () => {
    await open('reviews');
    await press('?');
    await shows('Code Review: keys');
    expect(frame()).toContain('only you');
    expect(frame()).toContain('asks first');
  });

  it('switches views with digits and shows what each is empty of', async () => {
    await open('outbox');
    await shows('Nothing waits to go out.');
    await press('3');
    await shows('No spaces yet. Press n to create one.');
    await press('4');
    await shows('Nothing needs you.');
  });

  it('reloads when the daemon records an event', async () => {
    await open('spaces');
    await shows('No spaces yet');
    seed();
    d.core.events.append({ type: 'space.created', data: {} } as never);
    await shows('Fix login');
  });
});

describe('the dashboard when the engine restarts', () => {
  it('says the engine is disconnected, then reconnects and reloads by itself', async () => {
    // The engine that runs now, by a pid of its own: a restart is a new pid with a new token.
    let running: { daemon: TestDaemon; pid: number } | null = { daemon: d, pid: 1 };
    const connect = (onDisconnect?: () => void) => {
      if (!running) return null;
      const { daemon: td, pid } = running;
      return {
        client: createDaemonClient({
          socketPath: td.socketPath,
          token: td.token,
          ...(onDisconnect ? { onDisconnect } : {}),
        }),
        info: { pid, socket: td.socketPath, token: td.token, version: 't', startedAt: 0 },
      };
    };
    daemon = await followDaemon({
      open: async (_start, onDisconnect) => connect(onDisconnect),
      probe: async () => running?.pid ?? null,
    });
    await open('spaces');
    await shows('No spaces yet');

    // The engine stops.
    await d.close();
    running = null;
    await shows('Engine disconnected. Reconnecting…');

    // Another one starts, with a space in it.
    d = await startTestDaemon();
    running = { daemon: d, pid: 2 };
    seed();
    await until(() => !frame().includes('Engine disconnected'), 'the reconnect');
    await shows('Fix login');
    await daemon.close();
  });
});
