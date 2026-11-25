import { describe, expect, it } from 'vitest';
import { detectUrls, parseLsofListeners, spaceListening } from '../src/spaces/listening';

describe('detectUrls', () => {
  it('finds the addresses a dev server prints, newest first', () => {
    const text = [
      '  dev server ready in 312 ms',
      '',
      '  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m',
      '  ➜  Network: http://192.168.1.20:5173/',
      'See https://example.org/guide for help.',
      '> Ready on http://0.0.0.0:3000.',
    ].join('\n');
    expect(detectUrls(text)).toEqual([
      { url: 'http://localhost:3000', port: 3000 },
      { url: 'http://192.168.1.20:5173', port: 5173 },
      { url: 'http://localhost:5173', port: 5173 },
    ]);
  });

  it('keeps colored URLs whole once the colors are gone', () => {
    expect(detectUrls('Local: \x1b[36mhttp://localhost:4321/\x1b[39m')).toEqual([
      { url: 'http://localhost:4321', port: 4321 },
    ]);
  });

  it('keeps paths, and moves a reprinted address to the front', () => {
    const text = 'http://127.0.0.1:8000/docs\nhttp://localhost:9000\nhttp://127.0.0.1:8000/docs';
    expect(detectUrls(text).map((u) => u.url)).toEqual([
      'http://127.0.0.1:8000/docs',
      'http://localhost:9000',
    ]);
  });

  it('leaves out public addresses and links on the web', () => {
    expect(detectUrls('http://8.8.8.8:53 https://example.com:8443 https://github.com/x')).toEqual([]);
  });

  it('reads wildcard IPv6 as localhost', () => {
    expect(detectUrls('listening on http://[::]:8080')).toEqual([
      { url: 'http://localhost:8080', port: 8080 },
    ]);
  });
});

describe('parseLsofListeners', () => {
  it('reads processes and their sockets', () => {
    const out = [
      'p501',
      'cnode',
      'n*:3000',
      'n[::1]:3000',
      'p777',
      'cpython3.12',
      'n127.0.0.1:8000',
      '',
    ].join('\n');
    expect(parseLsofListeners(out)).toEqual([
      { pid: 501, command: 'node', address: '*', port: 3000 },
      { pid: 501, command: 'node', address: '[::1]', port: 3000 },
      { pid: 777, command: 'python3.12', address: '127.0.0.1', port: 8000 },
    ]);
  });

  it('skips lines it cannot read', () => {
    expect(parseLsofListeners('p1\ncx\nnnot-a-socket\nf12\n')).toEqual([]);
  });
});

describe('spaceListening', () => {
  const listeners = [
    { pid: 10, command: 'node', address: '127.0.0.1', port: 5173 },
    { pid: 10, command: 'node', address: '*', port: 5173 },
    { pid: 20, command: 'db-server', address: '*', port: 40001 },
    { pid: 30, command: 'other-app', address: '127.0.0.1', port: 6000 },
  ];

  it("keeps the space's processes and its port block, and marks printed URLs live", () => {
    const result = spaceListening({
      spaceId: 'spc_1',
      portStart: 40000,
      pids: new Set([10]),
      listeners,
      printed: [
        { source: 'run', text: 'Local: http://localhost:5173/' },
        { source: 'terminal', text: 'old: http://localhost:4000 and again http://localhost:5173' },
      ],
      now: 42,
    });
    expect(result.ports).toEqual([
      { port: 5173, address: '*', pid: 10, command: 'node', url: 'http://localhost:5173', inBlock: false },
      {
        port: 40001,
        address: '*',
        pid: 20,
        command: 'db-server',
        url: 'http://localhost:40001',
        inBlock: true,
      },
    ]);
    expect(result.urls).toEqual([
      { url: 'http://localhost:5173', port: 5173, source: 'run', live: true },
      { url: 'http://localhost:4000', port: 4000, source: 'terminal', live: false },
    ]);
    expect(result.checkedAt).toBe(42);
  });

  it('is empty for a space with nothing running', () => {
    const result = spaceListening({
      spaceId: 'spc_2',
      portStart: null,
      pids: new Set(),
      listeners,
      printed: [],
      now: 1,
    });
    expect(result).toMatchObject({ ports: [], urls: [], portStart: null });
  });
});
