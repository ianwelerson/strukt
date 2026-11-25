import { accessSync, constants, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

type Resolve = (id: string) => string;
const SDK = '@anthropic-ai/claude-agent-sdk';

/** The installed Agent SDK's package.json, or null when it can't be found. */
function sdkPackage(
  resolve: Resolve,
): { version?: unknown; claudeCodeVersion?: unknown; entry: string } | null {
  try {
    const entry = resolve(SDK);
    const pkg = JSON.parse(readFileSync(join(dirname(entry), 'package.json'), 'utf8')) as {
      name?: unknown;
      version?: unknown;
      claudeCodeVersion?: unknown;
    };
    return pkg.name === SDK ? { ...pkg, entry } : null;
  } catch {
    return null;
  }
}

const defaultResolve = (): Resolve => createRequire(import.meta.url).resolve;

/**
 * The installed Agent SDK's version (`0.3.318`), read from its package.json next to its entry,
 * or null when it can't be found. Setup and health show it with the Claude provider (D19.2).
 */
export function agentSdkVersion(resolve: Resolve = defaultResolve()): string | null {
  const pkg = sdkPackage(resolve);
  return typeof pkg?.version === 'string' ? pkg.version : null;
}

/**
 * The Claude Code version the Agent SDK ships with and speaks to (`2.1.318`), or null. Your own
 * `claude` must be at least this version to run a session (ADR 0020).
 */
export function bundledClaudeCodeVersion(resolve: Resolve = defaultResolve()): string | null {
  const pkg = sdkPackage(resolve);
  return typeof pkg?.claudeCodeVersion === 'string' ? pkg.claudeCodeVersion : null;
}

/**
 * Strukt's own copy of Claude Code: the binary the Agent SDK ships for this Mac, in its
 * platform package (`@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`). Null when it isn't
 * installed. It matches the SDK's protocol by construction, so sessions that don't need your
 * CLI's own login run it (ADR 0020).
 */
export function bundledClaude(
  options: { resolve?: Resolve; platform?: string; arch?: string; exists?: (file: string) => boolean } = {},
): string | null {
  const pkg = sdkPackage(options.resolve ?? defaultResolve());
  if (!pkg) return null;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const exists =
    options.exists ??
    ((file: string) => {
      try {
        accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  try {
    // Resolved from the SDK's own folder, where pnpm and the packaged app put its platform package.
    const file = createRequire(pkg.entry).resolve(`${SDK}-${platform}-${arch}/claude`);
    return exists(file) ? file : null;
  } catch {
    return null;
  }
}
