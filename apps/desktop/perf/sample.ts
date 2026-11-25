/**
 * One soak sample: memory, heaps, DOM counts, timers, open files and child processes of every
 * part of Strukt (the app's main process, its window, each editor frame, the engine and the
 * editor server), plus the database's size and row counts.
 */
import type { DaemonClient } from '@strukt/api';
import type { CDPSession, ElectronApplication, Frame, Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { nameShim } from './app';
import { sessionOrSkip } from './cdp';

const run = promisify(execFile);
const mb = (bytes: number) => Math.round((bytes / 2 ** 20) * 10) / 10;

interface Proc {
  pid: number;
  ppid: number;
  rssKb: number;
  command: string;
}

/** Every process on the Mac, by pid, and their children. */
export async function processTable(): Promise<{ byPid: Map<number, Proc>; children: Map<number, number[]> }> {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,rss=,args='], { maxBuffer: 16 * 2 ** 20 });
  const byPid = new Map<number, Proc>();
  const children = new Map<number, number[]>();
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const proc = { pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]), command: m[4]! };
    byPid.set(proc.pid, proc);
    children.set(proc.ppid, [...(children.get(proc.ppid) ?? []), proc.pid]);
  }
  return { byPid, children };
}

/** A process and everything under it. */
export function tree(table: Awaited<ReturnType<typeof processTable>>, pid: number): Proc[] {
  const out: Proc[] = [];
  const stack = [pid];
  while (stack.length) {
    const p = stack.pop()!;
    const proc = table.byPid.get(p);
    if (!proc) continue;
    out.push(proc);
    stack.push(...(table.children.get(p) ?? []));
  }
  return out;
}

/** What a process of the editor server is, from its command line. */
export function editorPart(command: string): string {
  if (command.includes('--type=extensionHost')) return 'extensionHosts';
  if (command.includes('--type=fileWatcher')) return 'fileWatcher';
  if (command.includes('--type=ptyHost')) return 'ptyHost';
  if (command.includes('typingsInstaller')) return 'typings';
  if (command.includes('tsserver')) return 'tsservers';
  if (command.includes('server-main') || command.includes('out/server')) return 'server';
  if (/^\S*\bnode(\s|$)/.test(command)) return 'otherNode';
  return 'terminals';
}

/** Open file descriptors per pid (lsof). */
export async function openFiles(pids: number[]): Promise<Record<number, number>> {
  const live = pids.filter((p) => p > 0);
  if (!live.length) return {};
  const counts: Record<number, number> = {};
  try {
    const { stdout } = await run('lsof', ['-n', '-P', '-F', 'f', '-p', live.join(',')], {
      maxBuffer: 64 * 2 ** 20,
    });
    let pid = 0;
    for (const line of stdout.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line.startsWith('f')) counts[pid] = (counts[pid] ?? 0) + 1;
    }
  } catch (error) {
    // lsof exits 1 when one of the pids is gone; what it printed still counts.
    const stdout = (error as { stdout?: string }).stdout ?? '';
    let pid = 0;
    for (const line of stdout.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line.startsWith('f')) counts[pid] = (counts[pid] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * Counts the intervals a page has alive, from now on: wraps `setInterval` and `clearInterval`.
 * Safe to install twice.
 */
export const COUNT_INTERVALS = () => {
  const w = window as unknown as { __soakIntervals?: Set<unknown> };
  if (w.__soakIntervals) return;
  const live = new Set<unknown>();
  w.__soakIntervals = live;
  const set = window.setInterval.bind(window);
  const clear = window.clearInterval.bind(window);
  window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    const id = set(handler, timeout, ...args);
    live.add(id);
    return id;
  }) as typeof window.setInterval;
  window.clearInterval = ((id?: number) => {
    live.delete(id);
    clear(id);
  }) as typeof window.clearInterval;
};

interface PageVitals {
  heapMb: number;
  nodes: number;
  listeners: number;
  /** Listeners outside the AI conversations, and those inside them (they grow with the turns). */
  otherListeners: number;
  conversationListeners: number;
  documents: number;
  intervals: number;
  /**
   * Elements in the page, and those outside an AI conversation: a conversation grows with
   * every turn by design (its chapter bounds it), the rest of the page must not.
   */
  elements: number;
  otherElements: number;
  conversationElements: number;
}

/**
 * Heap after a full GC, DOM counters and live intervals of a page or an out-of-process frame.
 * `null` for a frame that has no CDP session of its own right now: it is sampled next time.
 */
async function pageVitals(app: ElectronApplication, target: Page | Frame): Promise<PageVitals | null> {
  const session = await sessionOrSkip(() => app.context().newCDPSession(target as Page));
  if (!session) return null;
  try {
    await session.send('HeapProfiler.collectGarbage');
    const heap = await session.send('Runtime.getHeapUsage');
    const dom = await session.send('Memory.getDOMCounters');
    await nameShim(target);
    await target.evaluate(COUNT_INTERVALS);
    const { intervals, elements, conversation } = await target.evaluate(() => ({
      intervals: (window as unknown as { __soakIntervals?: Set<unknown> }).__soakIntervals?.size ?? 0,
      elements: document.getElementsByTagName('*').length,
      conversation: document.querySelectorAll('[data-conversation] *').length,
    }));
    const inConversations = await conversationListeners(session);
    return {
      elements,
      otherElements: elements - conversation,
      conversationElements: conversation,
      heapMb: mb(heap.usedSize),
      nodes: dom.nodes,
      listeners: dom.jsEventListeners,
      otherListeners: dom.jsEventListeners - inConversations,
      conversationListeners: inConversations,
      documents: dom.documents,
      intervals,
    };
  } catch {
    return null;
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/**
 * Event listeners inside the AI conversations on the page (space, Home and review chats, marked
 * `data-conversation`), counted on each one's whole subtree.
 */
async function conversationListeners(session: CDPSession): Promise<number> {
  const { result } = await session.send('Runtime.evaluate', {
    expression: 'Array.from(document.querySelectorAll("[data-conversation]"))',
  });
  if (!result.objectId) return 0;
  try {
    const { result: items } = await session.send('Runtime.getProperties', {
      objectId: result.objectId,
      ownProperties: true,
    });
    let n = 0;
    for (const item of items) {
      if (!/^\d+$/.test(item.name) || !item.value?.objectId) continue;
      const { listeners } = await session.send('DOMDebugger.getEventListeners', {
        objectId: item.value.objectId,
        depth: -1,
        pierce: true,
      });
      n += listeners.length;
    }
    return n;
  } finally {
    await session.send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => undefined);
  }
}

export interface FrameVitals extends PageVitals {
  spaceId: string;
  pid: number;
  rssMb: number;
}

export interface Sample {
  /** Minutes since the soak started. */
  t: number;
  at: string;
  main: {
    pid: number;
    rssMb: number;
    heapMb: number;
    /** Memory V8 doesn't hold in its heap: buffers, and what Electron reports as private. */
    externalMb?: number;
    arrayBuffersMb?: number;
    privateMb?: number;
    timers: number;
    handles: number;
    fds: number;
  };
  shell: PageVitals & { pid: number; rssMb: number };
  /** The editor that stays loaded the whole run (the soak keeps coming back to it). */
  anchor: Partial<FrameVitals>;
  frames: FrameVitals[];
  app: { processes: number; renderers: number; rssMb: number; gpuMb: number };
  daemon: {
    pid: number;
    rssMb: number;
    heapMb: number;
    timers: number;
    handles: number;
    fds: number;
    children: number;
  };
  editor: {
    pid: number;
    rssMb: number;
    processes: number;
    fds: number;
    /** Memory by part (server, extension hosts, TypeScript servers, file watcher, terminals). */
    parts?: Record<string, number>;
    /** The same parts' process counts. */
    partCounts?: Record<string, number>;
  };
  store: { dbMb: number; rows: Record<string, number> };
  /** The Mac, as the governor reads it: free memory and swap in %, and its level. */
  mac: { freePct: number; swapPct: number; level: string };
  /**
   * The spaces' processes as the governor counts them (physical footprint) and as `ps` reads the
   * same pids (resident size), so a drift between the two shows.
   */
  governor: { groupsMb: number; psMb: number; processes: number };
  latency: { tabMs: number; spaceMs: number; openMs: number };
  activity: Record<string, number>;
}

const TABLES = [
  'events',
  'transcript',
  'calls',
  'dashboard_history',
  'memory_samples',
  'space_samples',
  'home_messages',
];

export function storeVitals(home: string): Sample['store'] {
  const db = path.join(home, 'strukt.db');
  const size = (f: string) => (existsSync(f) ? statSync(f).size : 0);
  const rows: Record<string, number> = {};
  try {
    const conn = new DatabaseSync(db, { readOnly: true });
    try {
      for (const table of TABLES) {
        try {
          rows[table] = Number((conn.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n);
        } catch {
          // A table this build doesn't have.
        }
      }
    } finally {
      conn.close();
    }
  } catch {
    // Busy: counted next time.
  }
  return { dbMb: mb(size(db) + size(`${db}-wal`) + size(`${db}-shm`)), rows };
}

const countOf = (resources: Record<string, number>, kinds: string[]) =>
  Object.entries(resources)
    .filter(([k]) => kinds.includes(k))
    .reduce((n, [, v]) => n + v, 0);
const TIMER_KINDS = ['Timeout', 'Immediate'];
const all = (resources: Record<string, number>) => Object.values(resources).reduce((n, v) => n + v, 0);

export async function takeSample(options: {
  t: number;
  app: ElectronApplication;
  win: Page;
  client: DaemonClient;
  home: string;
  anchorSpaceId: string;
  latency: Sample['latency'];
  activity: Record<string, number>;
}): Promise<Sample> {
  const { app, win, client } = options;
  await nameShim(app as unknown as { evaluate(expression: string): Promise<unknown> });
  const [mainInfo, health, editorStatus, table, governor, usage] = await Promise.all([
    app.evaluate(async ({ app: electronApp, webContents }) => {
      const memory = process.memoryUsage();
      const info = await process.getProcessMemoryInfo().catch(() => null);
      const resources: Record<string, number> = {};
      for (const kind of process.getActiveResourcesInfo()) resources[kind] = (resources[kind] ?? 0) + 1;
      const contents = webContents.getAllWebContents().find((w) => w.getType() === 'window');
      const frames = contents
        ? contents.mainFrame.framesInSubtree
            .filter((f) => f.url.startsWith('strukt-editor://') && f.url.includes('spaceId='))
            .map((f) => ({ url: f.url, pid: f.osProcessId }))
        : [];
      return {
        pid: process.pid,
        heapUsed: memory.heapUsed,
        external: memory.external,
        arrayBuffers: memory.arrayBuffers,
        privateKb: info?.private ?? NaN,
        resources,
        shellPid: contents?.getOSProcessId() ?? 0,
        frames,
        metrics: electronApp
          .getAppMetrics()
          .map((m) => ({ pid: m.pid, type: m.type, kb: m.memory.workingSetSize })),
      };
    }),
    client.api.health.query(),
    client.api.editor.status.query(),
    processTable(),
    client.api.governor.status.query().catch(() => null),
    client.api.governor.processes.query().catch(() => null),
  ]);
  const governed = (usage?.groups ?? []).flatMap((g) => g.processes);
  const rssOf = (pid: number) => mb((table.byPid.get(pid)?.rssKb ?? 0) * 1024);
  const daemonTree = tree(table, health.pid);
  const editorTree = editorStatus.pid ? tree(table, editorStatus.pid) : [];
  const fds = await openFiles([mainInfo.pid, health.pid, editorStatus.pid ?? 0]);

  const shell = await pageVitals(app, win);
  const frames: FrameVitals[] = [];
  for (const frame of win.frames()) {
    const url = frame.url();
    const spaceId = /[#&]spaceId=([^&]+)/.exec(url)?.[1];
    if (!url.startsWith('strukt-editor://') || !spaceId) continue;
    const vitals = await pageVitals(app, frame);
    const pid = mainInfo.frames.find((f) => f.url === url)?.pid ?? 0;
    if (vitals) frames.push({ spaceId: decodeURIComponent(spaceId), pid, rssMb: rssOf(pid), ...vitals });
  }
  const anchor = frames.find((f) => f.spaceId === options.anchorSpaceId) ?? {};

  return {
    t: Math.round(options.t * 100) / 100,
    at: new Date().toISOString(),
    main: {
      pid: mainInfo.pid,
      rssMb: rssOf(mainInfo.pid),
      heapMb: mb(mainInfo.heapUsed),
      externalMb: mb(mainInfo.external),
      arrayBuffersMb: mb(mainInfo.arrayBuffers),
      privateMb: mb(mainInfo.privateKb * 1024),
      timers: countOf(mainInfo.resources, TIMER_KINDS),
      handles: all(mainInfo.resources) - countOf(mainInfo.resources, TIMER_KINDS),
      fds: fds[mainInfo.pid] ?? NaN,
    },
    shell: {
      pid: mainInfo.shellPid,
      rssMb: rssOf(mainInfo.shellPid),
      ...(shell ?? {
        heapMb: NaN,
        nodes: NaN,
        listeners: NaN,
        otherListeners: NaN,
        conversationListeners: NaN,
        documents: NaN,
        intervals: NaN,
        elements: NaN,
        otherElements: NaN,
        conversationElements: NaN,
      }),
    },
    anchor,
    frames,
    app: {
      processes: mainInfo.metrics.length,
      renderers: mainInfo.metrics.filter((m) => m.type === 'Tab').length,
      rssMb: mb(mainInfo.metrics.reduce((n, m) => n + m.kb, 0) * 1024),
      gpuMb: mb(mainInfo.metrics.filter((m) => m.type === 'GPU').reduce((n, m) => n + m.kb, 0) * 1024),
    },
    daemon: {
      pid: health.pid,
      rssMb: mb(health.process.rss),
      heapMb: mb(health.process.heapUsed),
      timers: countOf(health.process.resources, TIMER_KINDS),
      handles: all(health.process.resources) - countOf(health.process.resources, TIMER_KINDS),
      fds: fds[health.pid] ?? NaN,
      // Everything it runs but the editor server: MCP servers, run commands, git.
      children: daemonTree.length - 1 - editorTree.length,
    },
    editor: {
      pid: editorStatus.pid ?? 0,
      rssMb: mb(editorTree.reduce((n, p) => n + p.rssKb, 0) * 1024),
      processes: editorTree.length,
      fds: editorStatus.pid ? (fds[editorStatus.pid] ?? NaN) : NaN,
      ...editorParts(editorTree),
    },
    store: storeVitals(options.home),
    mac: {
      freePct: Math.round((governor?.memory.free ?? NaN) * 100),
      swapPct: Math.round((governor?.memory.swap ?? NaN) * 100),
      level: governor?.memory.level ?? 'unknown',
    },
    governor: {
      groupsMb: mb(governed.reduce((n, p) => n + p.bytes, 0)),
      psMb: mb(governed.reduce((n, p) => n + (table.byPid.get(p.pid)?.rssKb ?? 0) * 1024, 0)),
      processes: governed.length,
    },
    latency: options.latency,
    activity: { ...options.activity },
  };
}

function editorParts(procs: Proc[]): { parts: Record<string, number>; partCounts: Record<string, number> } {
  const parts: Record<string, number> = {};
  const partCounts: Record<string, number> = {};
  for (const p of procs) {
    const part = editorPart(p.command);
    parts[part] = Math.round(((parts[part] ?? 0) + p.rssKb / 1024) * 10) / 10;
    partCounts[part] = (partCounts[part] ?? 0) + 1;
  }
  return { parts, partCounts };
}

/** The columns of the CSV, in order: every number in a sample but the per-frame list. */
export function csvRow(sample: Sample): Record<string, number | string> {
  const row: Record<string, number | string> = { t: sample.t, at: sample.at };
  const flat = (prefix: string, value: unknown) => {
    if (typeof value === 'number' || typeof value === 'string') row[prefix] = value;
    else if (value && typeof value === 'object' && !Array.isArray(value))
      for (const [k, v] of Object.entries(value)) flat(prefix ? `${prefix}.${k}` : k, v);
  };
  const { frames, t: _t, at: _at, ...rest } = sample;
  flat('', rest);
  row['frames.count'] = frames.length;
  row['frames.rssMb'] = Math.round(frames.reduce((n, f) => n + f.rssMb, 0) * 10) / 10;
  row['frames.heapMb'] = Math.round(frames.reduce((n, f) => n + f.heapMb, 0) * 10) / 10;
  return row;
}

export function toCsv(rows: Record<string, number | string>[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown) =>
    v === undefined
      ? ''
      : typeof v === 'string' && /[",\n]/.test(v)
        ? `"${v.replace(/"/g, '""')}"`
        : String(v);
  return `${[columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\n')}\n`;
}
