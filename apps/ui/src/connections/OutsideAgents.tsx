/**
 * Settings › Connections › Outside agents (D34.4, ADR 0068): Strukt as a local MCP server for
 * agents outside it. Off by default. The card says what they can do, gives the command to add,
 * turns the server on or off (the same setting as Settings › Advanced) and lists the agents that
 * called it lately (`outside.callers`).
 */
import { Button, Pill, Toggle } from '@strukt/ui-kit';
import { Cable } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import { ago } from '../work/types';
import { ConnectionCard } from './ConnectionCard';
import w from '../work/Work.module.css';

export const OUTSIDE_COMMAND = 'strukt mcp-server serve';
const KEY = 'advanced.mcpServer';

/** What an outside agent can do, in the order the server lists its tools. */
export const OUTSIDE_CAN =
  'List your spaces, read a space’s timeline and AI conversation, see the local URLs it serves, and message it once you allow that in Needs you';

/** An outside agent that called lately, as `outside.callers` returns it. */
export interface OutsideCaller {
  agent: string | null;
  calls: number;
  asked: number;
  lastAt: number;
  lastTool: string;
}

/** How many recent callers the card shows. */
const CALLERS_SHOWN = 3;

/** "Editor agent (3 calls, last 5m ago)". */
export function callerLine(c: OutsideCaller, now = Date.now()): string {
  const calls = c.calls === 1 ? '1 call' : `${c.calls} calls`;
  return `${c.agent ?? 'An agent with no name'} (${calls}, last ${ago(c.lastAt, now)})`;
}

const live = () =>
  typeof window !== 'undefined' && Boolean(window.strukt) && useWorkspace.getState().source === 'engine';

export function OutsideAgents() {
  const source = useWorkspace((s) => s.source);
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [callers, setCallers] = useState<OutsideCaller[]>([]);
  useEffect(() => {
    if (!live()) return;
    void window
      .strukt!.query<Record<string, unknown>>('settings.get', {})
      .then((v) => setOn(v[KEY] === true))
      .catch(() => {});
    void window
      .strukt!.query<OutsideCaller[]>('outside.callers', { limit: CALLERS_SHOWN })
      .then(setCallers)
      .catch(() => {});
  }, [source]);
  const change = async (next: boolean) => {
    setError(null);
    setOn(next);
    if (!live()) return;
    try {
      await window.strukt!.write('settings.set', { key: KEY, value: next });
    } catch (e) {
      setOn(!next);
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const copy = () =>
    void navigator.clipboard
      ?.writeText(OUTSIDE_COMMAND)
      .then(() => setCopied(true))
      .catch(() => setCopied(false));
  return (
    <ConnectionCard
      name="Strukt as an MCP server"
      logo={<Cable size={18} aria-hidden="true" />}
      subtitle="For agents that run outside Strukt, on this Mac"
      status={
        <Pill tone={on ? 'green' : 'muted'} dot>
          {on ? 'On' : 'Off'}
        </Pill>
      }
      rows={[
        { label: 'Command', value: OUTSIDE_COMMAND, mono: true },
        { label: 'They can', value: OUTSIDE_CAN },
        { label: 'Each call', value: 'Kept in the engine’s event log, without its arguments' },
        {
          label: 'Lately',
          value: callers.length
            ? callers.map((c) => callerLine(c)).join(', ')
            : 'No outside agent has called yet',
        },
      ]}
      actions={
        <>
          <Toggle checked={on} onChange={(v) => void change(v)} label="Let outside agents in" />
          <Button size="sm" variant="ghost" onClick={copy}>
            {copied ? 'Copied' : 'Copy command'}
          </Button>
        </>
      }
      messages={
        error ? (
          <p role="alert" className={w.stateErr}>
            {error}
          </p>
        ) : null
      }
    />
  );
}
