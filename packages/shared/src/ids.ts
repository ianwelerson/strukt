import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

function encode(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 31];
  return out;
}

/**
 * A short, time-ordered id with a readable prefix, such as `spc_0kz4m2x9q7c1d3f5`.
 * The first 9 characters encode the time in ms so ids sort by creation.
 */
export function newId(prefix: string): string {
  const time = Date.now().toString(32).padStart(9, '0');
  return `${prefix}_${time}${encode(randomBytes(8))}`;
}

/** A random secret for per-start tokens (hex, 256 bits). */
export function newToken(): string {
  return randomBytes(32).toString('hex');
}
