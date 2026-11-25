/** A server's tools in place (Explore this server), with what each does and whether it only reads. */
import { Dialog, Pill } from '@strukt/ui-kit';
import { useEffect, useState, type ReactNode } from 'react';
import type { McpServerView, McpTool } from '../work/mcpTypes';
import { useMcp } from '../work/useMcp';
import m from '../work/Mcp.module.css';

export function ToolsDialog({
  server,
  onClose,
  actions,
}: {
  server: Pick<McpServerView, 'id' | 'displayName' | 'command' | 'tools'>;
  onClose: () => void;
  /** More buttons for the footer, like Make a dashboard. */
  actions?: ReactNode;
}) {
  const [tools, setTools] = useState<McpTool[] | null>(null);
  useEffect(() => {
    useMcp
      .getState()
      .read<McpTool[]>('mcp.tools', { id: server.id })
      .then(setTools)
      .catch(() => setTools(server.tools.map((name) => ({ name, description: '', inputSchema: {} }))));
  }, [server]);
  return (
    <Dialog
      open
      width={560}
      closeLabel="Close"
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`${server.displayName} tools`}
      description={
        tools === null
          ? 'What each tool does, and whether it only reads.'
          : `${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}. Agents call them through this server. One that changes things asks first.`
      }
      footer={
        <>
          {actions}
          <span style={{ flex: 1 }} />
        </>
      }
    >
      <div className={m.tools}>
        {tools === null ? <small>Reading its tools…</small> : null}
        {(tools ?? []).map((t) => (
          <div key={t.name}>
            <span className={m.toolHead}>
              <b>{t.name}</b>
              {t.annotations?.destructiveHint === true ? (
                <Pill tone="red">Can delete</Pill>
              ) : t.annotations?.readOnlyHint === true ? (
                <Pill tone="muted">Only reads</Pill>
              ) : (
                <Pill tone="yellow">Asks first</Pill>
              )}
            </span>
            {t.description ? <small>{t.description}</small> : null}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
