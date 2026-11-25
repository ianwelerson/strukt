/**
 * The Linear through MCP check: Linear's MCP server, connected in Strukt and mapped as a tracker.
 * It runs the tracker contract inside the engine (`strukt connections check-tracker`), where the
 * server's sign-in lives, so its token never leaves the engine and nothing reads the Keychain.
 * The contract needs an issue set aside for checks (STRUKT_CHECK_LINEAR_MCP_ISSUE), assigned to
 * you. A read-only run only reads it. A full run also moves it, comments, changes its priority,
 * title and assignee, and the engine puts each change back.
 */
import type { TrackerCheckResult, TrackerCheckStep } from '@strukt/providers';
import { mcpServiceOf } from '@strukt/shared';
import type { ServiceCheck } from './run';

/** An MCP server as the engine lists it (`strukt mcp list`), with only what the check reads. */
export interface EngineMcpServer {
  id: string;
  displayName: string;
  registryName: string | null;
  /** Its address, or its command line. */
  command: string;
  enabled: boolean;
  status: string;
  error: string | null;
  /** The tracker it became (`mcp-linear-mcp`), once it is mapped. */
  providerId: string | null;
  mapping: { fit: { label: string } } | null;
}

/** A connection as the engine lists it (`strukt connections list`). */
export interface EngineConnection {
  id: string;
  kind: string;
  state: string;
  error: string | null;
}

/** The engine calls the check makes. Each runs inside the engine, with its own credentials. */
export interface TrackerEngine {
  mcpServers(): Promise<readonly EngineMcpServer[]>;
  connections(): Promise<readonly EngineConnection[]>;
  checkTracker(input: { providerId: string; key: string; readOnly: boolean }): Promise<TrackerCheckResult>;
}

export interface LinearMcpCheckOptions {
  /** The running engine, or null when none answers. */
  engine: () => Promise<TrackerEngine | null>;
  /** The key of an issue assigned to you and set aside for checks (`HBR-99`). */
  issue?: string;
}

const ISSUE_VAR = 'STRUKT_CHECK_LINEAR_MCP_ISSUE';
const KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const SIGN_IN = 'Sign in again in Settings › Connections.';

/** Linear's server among the engine's MCP servers, by its name, address or registry name. */
export const linearServerOf = (servers: readonly EngineMcpServer[]): EngineMcpServer | undefined =>
  servers.find(
    (s) => mcpServiceOf({ names: [s.displayName, s.id, s.registryName, s.command] })?.name === 'Linear',
  );

const failures = (steps: readonly TrackerCheckStep[]) =>
  steps.filter((s) => s.status === 'failed').map((s) => `${s.name}: ${s.detail}`);

/** An engine from before read-only checks refuses the field. Say how to get one that has it. */
function engineCall<T>(call: Promise<T>): Promise<T> {
  return call.catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (/unrecognized key/i.test(message) && /readOnly/.test(message))
      throw new Error('The engine is older than this check. Restart it from this version of Strukt.');
    throw error;
  });
}

export function linearMcpCheck(options: LinearMcpCheckOptions): ServiceCheck {
  const key = options.issue?.trim() || undefined;
  let engine: TrackerEngine | null = null;
  let server: EngineMcpServer | undefined;
  const noKey = () => (key ? null : `${ISSUE_VAR} is not set.`);

  return {
    id: 'linear-mcp',
    name: 'Linear through MCP',
    async ready() {
      if (key && !KEY.test(key)) return `${ISSUE_VAR} should be an issue key like HBR-99.`;
      engine = await options.engine();
      if (!engine)
        return 'the engine isn’t running. Open Strukt or run strukt daemon start, with Linear’s MCP server connected.';
      server = linearServerOf(await engine.mcpServers());
      if (!server)
        return 'Linear’s MCP server isn’t connected. Add it in Settings › Connections and sign in.';
      if (!server.enabled) return 'Linear’s MCP server is turned off in Settings › Connections.';
      if (server.status === 'needs_auth') return `Linear’s MCP server needs you to sign in. ${SIGN_IN}`;
      if (server.status !== 'connected')
        return `Linear’s MCP server isn’t connected${server.error ? `: ${server.error}` : ''}. ${SIGN_IN}`;
      if (!server.providerId)
        return 'Linear’s MCP server isn’t mapped as a tracker yet. Map it in Settings › Connections.';
      const tracker = (await engine.connections()).find((c) => c.id === server!.providerId);
      if (tracker?.state !== 'connected')
        return `Linear’s MCP server isn’t connected as a tracker${tracker?.error ? `: ${tracker.error}` : ''}. ${SIGN_IN}`;
      return null;
    },
    steps: [
      {
        name: 'Connect',
        async run() {
          const fit = server!.mapping?.fit.label;
          return `${server!.displayName} is connected as a tracker${fit ? `, ${fit}` : ''}.`;
        },
      },
      {
        name: 'Read data',
        skip: noKey,
        timeoutMs: 120_000,
        async run() {
          const result = await engineCall(
            engine!.checkTracker({ providerId: server!.providerId!, key: key!, readOnly: true }),
          );
          const failed = failures(result.steps);
          if (failed.length) throw new Error(failed.join(' '));
          const reads = result.steps.filter((s) => s.status === 'passed');
          const [who, assigned] = reads;
          const lines = [`${reads.length} reads passed on ${key}`, who?.detail, assigned?.detail];
          return `${lines.flatMap((l) => (l ? [l.replace(/\.$/, '')] : [])).join('. ')}.`;
        },
      },
      {
        name: 'Change an issue and put it back',
        writes: true,
        skip: noKey,
        timeoutMs: 300_000,
        async run() {
          const result = await engineCall(
            engine!.checkTracker({ providerId: server!.providerId!, key: key!, readOnly: false }),
          );
          const notBack = result.undone.filter((u) => !u.ok).map((u) => u.what);
          const failed = failures(result.steps);
          if (notBack.length)
            failed.push(`Couldn’t put back: ${notBack.join(', ')}. Do it by hand in Linear.`);
          if (failed.length) throw new Error(failed.join(' '));
          const ran = result.steps.filter((s) => s.status === 'passed').length;
          const skipped = result.steps.filter((s) => s.status === 'skipped').map((s) => s.name);
          return (
            `${ran} of ${result.steps.length} contract steps passed on ${key}, ${result.undone.length} changes put back.` +
            (skipped.length ? ` Skipped: ${skipped.join(', ')}.` : '')
          );
        },
      },
    ],
  };
}
