import net from 'node:net';
import { PORT_BLOCK } from './ports';

/**
 * Addresses a dev server may listen on. macOS lets a socket bind 127.0.0.1:N while another
 * holds 0.0.0.0:N (SO_REUSEADDR), so a port is free only when each of these binds.
 */
const ADDRESSES = ['127.0.0.1', '0.0.0.0', '::1', '::'];

function binds(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', (e: NodeJS.ErrnoException) =>
      // No IPv6 on this Mac: nothing can hold the port there either.
      resolve(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT'),
    );
    server.listen({ host, port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/** True when nothing listens on `port` on any local address. */
export async function portFree(port: number): Promise<boolean> {
  for (const host of ADDRESSES) if (!(await binds(host, port))) return false;
  return true;
}

/** True when every port of the block starting at `start` is free. */
export async function portBlockFree(start: number, size = PORT_BLOCK): Promise<boolean> {
  for (let p = start; p < start + size; p++) if (!(await portFree(p))) return false;
  return true;
}

/** Tells whether a block of ports is free right now. Replaceable in tests. */
export type PortBlockCheck = (start: number) => Promise<boolean>;
