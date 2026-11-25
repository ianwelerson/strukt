/**
 * The shape of a secret every layer agrees on: what the Keychain store saves, and what the
 * window may hand the engine. One place, so a check in one layer never refuses what another took.
 */

/** The longest secret Strukt saves: room for an OAuth client and its tokens, JWTs included. */
export const SECRET_MAX_LENGTH = 16_384;

/**
 * Keys and tokens are printable ASCII. Spaces, quotes and backslashes are fine. Line breaks and
 * other characters are not: macOS's `security` tool would hand them back as hex.
 */
const PRINTABLE = /^[\x20-\x7e]+$/;

export function isSecretValue(value: unknown, max: number = SECRET_MAX_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= Math.min(max, SECRET_MAX_LENGTH) &&
    PRINTABLE.test(value)
  );
}

/** What a refused secret's message says, from your side. */
export const SECRET_RULE = `A key or token is one line of plain characters, up to ${SECRET_MAX_LENGTH.toLocaleString('en-US')} long.`;
