// Claude Code UserPromptSubmit hook (passed with --settings by the agent.launch.before hook).
// With Pace work by memory off, a turn waits here for a free work slot, as in Strukt
// (ADR 0038): "Waiting for a work slot, 2nd in line". Exit 0 lets the prompt through.
import { createConnection } from 'node:net';

const SOCKET = process.env.STRUKT_ENGINE_SOCKET;
const SPACE = process.env.STRUKT_SPACE_ID;
const LIMIT_MS = 9 * 60_000;

const ask = () =>
  new Promise((resolve) => {
    if (!SOCKET || !SPACE) return resolve({ go: true });
    const c = createConnection(SOCKET);
    let buf = '';
    c.on('connect', () =>
      c.write(
        `${JSON.stringify({
          op: 'turn.may',
          spaceId: SPACE,
          // Which terminal this turn is in, and whether another Strukt plugin started this agent
          // for its own task (STRUKT_TASK): its turns aren't the workflow's.
          terminal: process.env.ORCA_TERMINAL_HANDLE ?? null,
          task: process.env.STRUKT_TASK ?? null,
        })}\n`,
      ),
    );
    c.on('data', (d) => (buf += d));
    c.on('end', () => {
      try {
        const m = JSON.parse(buf);
        resolve(m.ok ? m.result : { go: true });
      } catch {
        resolve({ go: true });
      }
    });
    c.on('error', () => resolve({ go: true })); // no engine: never block the person
  });

const started = Date.now();
let told = false;
for (;;) {
  const r = await ask();
  if (r.go) process.exit(0);
  if (!told) {
    process.stderr.write(`Strukt: waiting for a work slot, ${r.place} of ${r.waiting} in line.\n`);
    told = true;
  }
  if (Date.now() - started > LIMIT_MS) process.exit(0);
  await new Promise((res) => setTimeout(res, 2000));
}
