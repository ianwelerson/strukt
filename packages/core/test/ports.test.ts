import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { portBlockFree, portFree } from '../src/spaces/portCheck';
import {
  allocateFreePortBlock,
  inEphemeralRange,
  movePorts,
  PORT_END,
  PORT_START,
} from '../src/spaces/ports';

const listen = (host: string, port = 0) =>
  new Promise<net.Server>((resolve) => {
    const s = net.createServer();
    s.listen({ host, port }, () => resolve(s));
  });
const close = (s: net.Server) => new Promise((r) => s.close(r));

describe('space ports', () => {
  it('stays below the ephemeral range', () => {
    expect(PORT_START).toBeGreaterThanOrEqual(1024);
    expect(PORT_END).toBeLessThanOrEqual(49152);
    expect(inEphemeralRange(PORT_END - 10)).toBe(false);
    expect(inEphemeralRange(49150)).toBe(true);
    expect(inEphemeralRange(56000)).toBe(true);
  });

  it('sees a port held on any local address', async () => {
    for (const host of ['127.0.0.1', '0.0.0.0', '::']) {
      const s = await listen(host);
      const port = (s.address() as net.AddressInfo).port;
      expect(await portFree(port), host).toBe(false);
      expect(await portBlockFree(port - 3, 10), host).toBe(false);
      await close(s);
      expect(await portFree(port), host).toBe(true);
    }
  });

  it('skips blocks that spaces hold or that are busy', async () => {
    const tried: number[] = [];
    const block = await allocateFreePortBlock([40000], async (p) => {
      tried.push(p);
      return p !== 40010;
    });
    expect(block).toBe(40020);
    expect(tried).toEqual([40010, 40020]);
    await expect(allocateFreePortBlock([], async () => false, 3)).rejects.toThrow(/No free port block/);
  });

  it('moves only the values in the old block', () => {
    expect(movePorts('PORT=56000\nexport WEB_PORT=56009 # web\nDB_PORT=5432\nX=56001\n', 56000, 40100)).toBe(
      'PORT=40100\nexport WEB_PORT=40109 # web\nDB_PORT=5432\nX=56001\n',
    );
  });
});
