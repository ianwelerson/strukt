/**
 * Writes test/replays/sample-fake-sdk.ndjson: the fake SDK's stream through the recorder, as a
 * sample of the format until the release checks record real ones. `pnpm tsx test/make-sample-replay.ts`.
 */
import { memorySecrets } from '@strukt/providers';
import { collectUntil } from '@strukt/providers/contract';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createClaudeProvider } from '../src/provider';
import { createReplayRecorder, REPLAYS_DIR } from '../src/replay';
import { createFakeSdk } from './fake-sdk';

const recorder = createReplayRecorder({ secrets: ['sk-ant-sample-0000'] });
const provider = createClaudeProvider({
  secrets: memorySecrets({ 'anthropic.apiKey': 'sk-ant-sample-0000' }),
  query: createFakeSdk().query,
  baseEnv: {},
  onSdkMessage: recorder.tap,
});
const session = provider.startSession({
  cwd: '/tmp/space',
  model: 'claude-haiku-5-5',
  promptSuggestions: true,
});
const events = session.events[Symbol.asyncIterator]();
for (const text of ['Read README.md', 'And the tests?']) {
  session.send({ text });
  await collectUntil(events, (e) => e.type === 'suggestion');
}
await session.close();
writeFileSync(path.join(REPLAYS_DIR, 'sample-fake-sdk.ndjson'), recorder.ndjson());
