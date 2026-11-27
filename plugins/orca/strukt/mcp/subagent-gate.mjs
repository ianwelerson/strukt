// Claude Code's PreToolUse and PostToolUse hook on Task and Agent: asks the Strukt plugin whether one
// more sub-agent may start in this workspace (Strukt's ai.subAgents cap, and memory: one at a time
// when tight, none at critical), and tells it when one ends. If the engine can't be reached the
// call goes ahead: a missing engine never blocks your work.
import { createConnection } from 'node:net';

const phase = process.argv[2] === 'end' ? 'end' : 'start';
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  let call = {};
  try {
    call = JSON.parse(input);
  } catch {
    // Not JSON: nothing to gate.
  }
  const socket = process.env.STRUKT_ENGINE_SOCKET;
  if (!socket) process.exit(0);
  const c = createConnection(socket);
  let buf = '';
  const done = () => process.exit(0);
  setTimeout(done, 10_000);
  c.on('connect', () =>
    c.write(
      `${JSON.stringify({ op: `subagent.${phase}`, spaceId: process.env.STRUKT_SPACE_ID, toolUseId: call.tool_use_id })}\n`,
    ),
  );
  c.on('data', (d) => (buf += d));
  c.on('error', done);
  c.on('end', () => {
    try {
      const r = JSON.parse(buf);
      if (phase === 'start' && r.ok && r.result && r.result.allow === false) {
        process.stdout.write(
          JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: r.result.reason,
            },
          }),
        );
      }
    } catch {
      // An engine that doesn't answer never blocks the agent.
    }
    done();
  });
});
