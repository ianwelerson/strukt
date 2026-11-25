/** The replay fixtures in test/replays (D22.2), read for the tests. */
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseReplay, REPLAYS_DIR } from '../src/replay';

export { createReplaySdk, replayTurns } from '../src/replay';

/** Every replay in test/replays, by file name. */
export function replayFiles(dir = REPLAYS_DIR): { name: string; messages: SDKMessage[] }[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ndjson'))
    .sort()
    .map((name) => ({ name, messages: parseReplay(readFileSync(path.join(dir, name), 'utf8')) }));
}
