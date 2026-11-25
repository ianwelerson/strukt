/**
 * `pnpm release:services`: a short run against each tested service (packages/service-checks).
 * `pnpm release` runs it before tagging and puts the results in the tag's message, which the
 * release workflow adds to the release notes. See docs/releasing.md.
 *
 *   --read-only           skip steps that write to a service or spend AI tokens
 *   --only claude,github  check only these services
 *   --notes <file>        write the release notes' section to this file
 *   --skip <why>          check nothing, and write a section that says so and why
 *   --no-keychain         read credentials from the environment only
 *   --record-replays      save the Claude checks' message streams, redacted, as replay
 *                         fixtures in packages/provider-claude/test/replays (D22.2)
 *
 * Credentials come from the environment, then the Keychain (macOS). Never from files. Linear
 * through MCP runs inside the engine that is already running (STRUKT_HOME, or the default data
 * folder), which keeps the server's sign-in. The check never starts one.
 * Exit codes: 0 every service passed, 2 one failed, 3 some were not checked or not fully, 1 the
 * checks couldn't run.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { keychainSecrets } from '../../apps/daemon/src/keychain';
import { connectDaemon, type DaemonClient } from '../../packages/api/src/index';
import {
  notRunNotes,
  overall,
  Redactor,
  releaseNotes,
  runChecks,
  serviceChecks,
  summary,
  type TrackerEngine,
} from '../../packages/service-checks/src/index';
import { REPLAY_FILES, REPLAYS_DIR } from '../../packages/provider-claude/src/replay';
import { struktPaths } from '../../packages/shared/src/index';
import { SERVICE_CHECK_IDS, type ServiceCheckId } from '../../packages/shared/src/services';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const notesFile = value('--notes');
const write = (text: string) => {
  if (notesFile) writeFileSync(notesFile, text);
};

const skip = value('--skip');
if (skip !== undefined) {
  write(notRunNotes(skip || 'skipped.'));
  process.stdout.write(`Tested services: not checked (${skip || 'skipped'}).\n`);
  process.exit(3);
}

const only = value('--only')
  ?.split(',')
  .map((s) => s.trim())
  .filter(Boolean);
for (const id of only ?? [])
  if (!(SERVICE_CHECK_IDS as readonly string[]).includes(id)) {
    process.stderr.write(`No check named ${id}. Checks: ${SERVICE_CHECK_IDS.join(', ')}.\n`);
    process.exit(1);
  }

const readOnly = flag('--read-only');
const redactor = new Redactor();
let client: DaemonClient | undefined;
/** The engine that is running, if any. Its token stays out of the output like any other secret. */
const engine = async (): Promise<TrackerEngine | null> => {
  const connection = await connectDaemon(struktPaths());
  if (!connection) return null;
  redactor.add(connection.info.token);
  client = connection.client;
  const { api } = connection.client;
  return {
    mcpServers: () => api.mcp.list.query(),
    connections: () => api.integrations.list.query(),
    checkTracker: (input) => api.integrations.checkTracker.mutate({ ...input, confirmed: true }),
  };
};
const checks = serviceChecks({
  env: process.env,
  engine,
  ...(process.platform === 'darwin' && !flag('--no-keychain') ? { keychain: keychainSecrets() } : {}),
  redactor,
  ...(only ? { only: only as ServiceCheckId[] } : {}),
  ...(flag('--record-replays')
    ? {
        replays: (id: keyof typeof REPLAY_FILES, ndjson: string) => {
          const file = path.join(REPLAYS_DIR, REPLAY_FILES[id]);
          writeFileSync(file, ndjson);
          process.stdout.write(`Saved the ${id} replay to ${path.relative(process.cwd(), file)}.\n`);
        },
      }
    : {}),
});
process.stdout.write(`Checking ${checks.map((c) => c.name).join(', ')}${readOnly ? ', read only' : ''}…\n`);
const results = await runChecks(checks, {
  readOnly,
  redactor,
  onResult: (r) => process.stdout.write(`${summary([r])}\n`),
});
await client?.close().catch(() => undefined);
write(releaseNotes(results, { readOnly }));
const outcome = overall(results);
process.exit(outcome === 'passed' ? 0 : outcome === 'failed' ? 2 : 3);
