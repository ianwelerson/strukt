/**
 * Test helpers for agents that take Strukt's tools over MCP (D23): wrap a fake provider so each
 * session serves its host tools on an endpoint and closes it with the session, and run the fake
 * stdio agent (a separate process) against a session's handover.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { AgentProvider, AgentSession, SessionOptions } from '../agent';
import { serveSessionHostTools, type SessionHostTools, type StdioServerConfig } from './handover';

/** The fake stdio agent's file: Node runs it as is. */
export const FAKE_STDIO_AGENT = path.join(import.meta.dirname, 'fake-stdio-agent.ts');

export interface FakeAgentReport {
  tools: string[];
  results: { tool: string; text: string; isError: boolean }[];
  error?: unknown;
}

/**
 * Runs the fake stdio agent: it reads its MCP config on stdin, starts the `strukt` server (the
 * shim), lists the tools, makes the calls and reports what came back.
 */
export function runFakeStdioAgent(
  strukt: StdioServerConfig,
  calls: readonly { tool: string; args?: Record<string, unknown> }[],
): Promise<FakeAgentReport> {
  const child = spawn(process.execPath, [FAKE_STDIO_AGENT], { stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
  child.stdin.end(JSON.stringify({ mcpServers: { strukt }, calls }));
  return new Promise((resolve, reject) =>
    child.on('close', () => {
      try {
        resolve(JSON.parse(out.trim()) as FakeAgentReport);
      } catch {
        reject(new Error(`The fake agent printed no report: ${out.slice(0, 200)}`));
      }
    }),
  );
}

/**
 * An agent provider that runs its host tools over MCP, as a non-Claude agent would: each session
 * gets an endpoint, which closes with the session. `served` maps a session's options to it.
 */
export function overMcp(
  inner: AgentProvider,
  options: { root?: string; localhost?: boolean } = {},
): AgentProvider & { served: Map<SessionOptions, Promise<SessionHostTools | null>> } {
  const served = new Map<SessionOptions, Promise<SessionHostTools | null>>();
  return {
    id: inner.id,
    displayName: inner.displayName,
    capabilities: { ...inner.capabilities, hostTools: true },
    models: () => inner.models(),
    served,
    startSession(opts): AgentSession {
      const tools = serveSessionHostTools(opts, options);
      served.set(opts, tools);
      const session = inner.startSession(opts);
      return {
        get events() {
          return session.events;
        },
        sessionId: session.sessionId,
        send: (m) => session.send(m),
        interrupt: () => session.interrupt(),
        setModel: (m, e) => session.setModel(m, e),
        contextUsage: () => session.contextUsage(),
        compact: () => session.compact(),
        async close() {
          await (await tools)?.close();
          await session.close();
        },
      };
    },
  };
}
