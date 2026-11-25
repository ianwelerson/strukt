import type { DiagnosticsStatus } from '@strukt/shared/browser';
import { Button } from '@strukt/ui-kit';
import { Copy, Download } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import v from '../views/Views.module.css';
import c from './Catalog.module.css';
import { Row } from './CatalogForm';

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));

export const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** What the Recorded row says: recording or not, size, samples and cost. */
export function recordedHint(d: DiagnosticsStatus): string {
  const size = `${sizeText(d.size.bytes)} on this Mac`;
  if (!d.recording) return d.size.bytes ? `Not recording, ${size}` : 'Not recording';
  const parts = [
    `Recording since ${clock(d.since ?? Date.now())}`,
    size,
    `${d.samples} sample${d.samples === 1 ? '' : 's'}`,
  ];
  if (d.paused) parts.push(`waiting while ${d.paused}`);
  else if (d.samples) parts.push(`${d.overhead.cpuShare}% of one core`);
  return parts.join(', ');
}

/**
 * Settings › Advanced › Diagnostics, under the Record diagnostics setting: what is recorded,
 * Export, and the command that starts the Claude session reading it. Read-only: the session
 * runs only when you start it in a terminal.
 */
export function DiagnosticsRows() {
  const [status, setStatus] = useState<DiagnosticsStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const read = useCallback(
    () =>
      window.strukt
        ?.query<DiagnosticsStatus>('diagnostics.status')
        .then(setStatus)
        .catch(() => setStatus(null)),
    [],
  );
  useEffect(() => {
    void read();
    const timer = setInterval(() => void read(), 15_000);
    const off = window.strukt?.onEngineEvent((e) => {
      if (e.type === 'diagnostics.started' || e.type === 'diagnostics.stopped') void read();
    });
    return () => {
      clearInterval(timer);
      off?.();
    };
  }, [read]);
  if (!window.strukt || !status) return null;

  async function exportFile() {
    setError(null);
    setDone(null);
    try {
      const bundle = await window.strukt!.query('diagnostics.export', { since: '24h' });
      const blob = new Blob([`${JSON.stringify(bundle, null, 2)}\n`], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `strukt-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      setDone(
        'Exported the last 24 hours: a summary and the raw samples, without keys, prompts or file contents.',
      );
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function copyCommand() {
    await navigator.clipboard?.writeText(status!.run.loop);
    setDone('Copied. Paste it in a terminal to start the session.');
  }

  return (
    <div className={v.fgroup} aria-label="Diagnostics status">
      <Row label="Recorded" hint={recordedHint(status)}>
        <Button
          size="sm"
          icon={<Download size={14} />}
          disabled={!status.size.bytes}
          onClick={() => void exportFile()}
        >
          Export
        </Button>
      </Row>
      <Row
        label="Map it with Claude"
        hint={`Runs ${status.run.model} every ${status.run.every} in a terminal and keeps ${status.run.findings}. It spends tokens only while you run it.`}
      >
        <Button size="sm" icon={<Copy size={14} />} onClick={() => void copyCommand()}>
          Copy command
        </Button>
      </Row>
      {done ? <p className={v.mut}>{done}</p> : null}
      {error ? <p className={c.err}>{error}</p> : null}
    </div>
  );
}
