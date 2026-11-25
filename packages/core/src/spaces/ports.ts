/** Each space gets its own block of ports so dev servers never collide. */
export const PORT_BLOCK = 10;
/**
 * Blocks come from 40000 up to just below 49152, where macOS's ephemeral range starts (49152 to
 * 65535): the system hands those out for outgoing connections, so a space's dev server could
 * find its port taken by any app's connection.
 */
export const PORT_START = 40000;
export const PORT_END = 49150;
/** The first port macOS may hand out on its own. */
export const EPHEMERAL_START = 49152;

/** True when any port of the block lies in macOS's ephemeral range (older spaces). */
export const inEphemeralRange = (blockStart: number): boolean => blockStart + PORT_BLOCK > EPHEMERAL_START;

/** The first free block start, given the starts already in use. */
export function allocatePortBlock(inUse: Iterable<number>, start = PORT_START, end = PORT_END): number {
  const taken = new Set(inUse);
  for (let p = start; p + PORT_BLOCK <= end; p += PORT_BLOCK) if (!taken.has(p)) return p;
  throw new Error('No free port block left. Archive a space to free one.');
}

/**
 * The first block no space holds and nothing on the Mac listens on (`free` test-binds it).
 * Gives up after `attempts` busy blocks.
 */
export async function allocateFreePortBlock(
  inUse: Iterable<number>,
  free: (blockStart: number) => Promise<boolean>,
  attempts = 50,
): Promise<number> {
  const skip = new Set(inUse);
  for (let i = 0; i < attempts; i++) {
    const p = allocatePortBlock(skip);
    if (await free(p)) return p;
    skip.add(p);
  }
  throw new Error(`No free port block found after trying ${attempts}. Stop some dev servers and retry.`);
}

/**
 * Moves an env file's port values from one block to another: a value in the old block becomes
 * the same offset in the new one. Everything else stays as written.
 */
export function movePorts(envText: string, from: number, to: number): string {
  return envText
    .split('\n')
    .map((line) => {
      const m = line.match(
        /^(\s*(?:export\s+)?[A-Z0-9_]*PORT[A-Z0-9_]*\s*=\s*)(['"]?)(\d{2,5})\2(\s*(?:#.*)?)$/,
      );
      if (!m) return line;
      const port = Number(m[3]);
      if (port < from || port >= from + PORT_BLOCK) return line;
      return `${m[1]}${m[2]}${to + (port - from)}${m[2]}${m[4]}`;
    })
    .join('\n');
}

/**
 * Rewrites port variables in an env file for a space. The first port variable gets the block's
 * first port, the next one the second, and so on. Values that aren't plain port numbers stay.
 */
export function rewritePorts(
  envText: string,
  blockStart: number,
): { text: string; ports: Record<string, number> } {
  const ports: Record<string, number> = {};
  let next = blockStart;
  const text = envText
    .split('\n')
    .map((line) => {
      const m = line.match(
        /^(\s*(?:export\s+)?)([A-Z0-9_]*PORT[A-Z0-9_]*)(\s*=\s*)(['"]?)(\d{2,5})\4(\s*(?:#.*)?)$/,
      );
      if (!m || next >= blockStart + PORT_BLOCK) return line;
      const [, pre, name, eq, q, , post] = m;
      const port = next++;
      ports[name!] = port;
      return `${pre}${name}${eq}${q}${port}${q}${post}`;
    })
    .join('\n');
  return { text, ports };
}
