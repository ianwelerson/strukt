/**
 * Plays the app or the CLI: starts the daemon with the start helper, prints what it got, and
 * quits. The lifecycle test then checks the daemon is still running.
 */
import { ensureDaemon } from '@strukt/api';

const [home, entry] = process.argv.slice(2);
if (!home || !entry) throw new Error('usage: start-and-exit <home> <entry>');

const { info, started, client } = await ensureDaemon({ home, entry, timeoutMs: 20_000 });
await client.close();
process.stdout.write(JSON.stringify({ pid: info.pid, started, parent: process.pid }));
process.exit(0);
