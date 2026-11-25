/**
 * A fake agent for the reaping tests: starts a long-running "MCP server" child the way Claude
 * Code starts stdio servers (one that ignores SIGTERM), prints `<agent pid> <server pid>`, then
 * runs until stopped. Reading a line on stdin makes it exit by itself, leaving the server behind.
 */
export const FAKE_AGENT = `
const { spawn } = require('node:child_process');
const server = spawn(
  process.execPath,
  ['-e', 'process.on("SIGTERM", () => {}); process.stdout.write("ready"); setInterval(() => {}, 60000)'],
  { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, STRUKT_PROCESS: 'mcp' } },
);
// Report once the server ignores SIGTERM, so the test sees the SIGKILL step too.
server.stdout.once('data', () => {
  server.stdout.destroy();
  process.stdout.write(process.pid + ' ' + server.pid + '\\n');
});
process.stdin.once('data', () => process.exit(0));
setInterval(() => {}, 60000);
`;
