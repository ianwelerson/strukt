/**
 * Remove, after you confirm (UF-021). A server defined in the repo's `.strukt/mcp.json` asks
 * which: this project only (the entry stays for teammates, and it doesn't wait for you here
 * again), or also out of the repo's file (a change you then commit).
 */
import { Button, Dialog, Segmented } from '@strukt/ui-kit';
import { useState } from 'react';
import type { McpServerView } from '../work/mcpTypes';
import f from './mcp.module.css';

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const errText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

export function RemoveServer({
  server,
  projectName,
  onClose,
  onDone,
}: {
  server: Pick<McpServerView, 'id' | 'displayName' | 'scope' | 'repoKey'>;
  projectName?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const inRepo = server.scope === 'project' && Boolean(server.repoKey);
  const [from, setFrom] = useState<'here' | 'repo'>('here');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = projectName ?? 'this project';
  async function remove() {
    const b = bridge();
    if (!b) return;
    setBusy(true);
    setError(null);
    try {
      await b.write('mcp.remove', { id: server.id, fromRepo: inRepo && from === 'repo' });
      onDone();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      width={520}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Remove ${server.displayName}?`}
      description="Agents, chats and dashboards stop using it, and its keys leave your Keychain."
      footer={
        <>
          <span style={{ flex: 1 }} />
          <Button onClick={onClose}>Keep it</Button>
          <Button variant="danger" loading={busy} onClick={() => void remove()}>
            {inRepo && from === 'repo' ? 'Remove and change .strukt/mcp.json' : 'Remove'}
          </Button>
        </>
      }
    >
      <div className={f.flow}>
        {inRepo ? (
          <div className={f.field}>
            <Segmented
              label="Remove from"
              value={from}
              onChange={setFrom}
              options={[
                { value: 'here', label: `${here} only` },
                { value: 'repo', label: "Also from the repo's .strukt/mcp.json" },
              ]}
            />
            <p className={f.note}>
              {from === 'here'
                ? `The repo's entry stays for your teammates. It won't wait for you or be recommended in ${here} again.`
                : `Strukt takes its ${server.repoKey} entry out of .strukt/mcp.json. The project's Connections then offers to add the change to the config space.`}
            </p>
          </div>
        ) : null}
        {error ? (
          <p className={f.err} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
