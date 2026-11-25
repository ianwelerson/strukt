/**
 * Looks up a service's official MCP server on its own website (ADR 0040). It spends a small AI
 * call from your account, so it always asks first and names the site it reads.
 */
import { Button, Dialog, Input, Label } from '@strukt/ui-kit';
import { useState } from 'react';
import type { OfficialLookupResult, RegistryServer } from '../work/mcpTypes';
import f from './mcp.module.css';

const errText = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

/** A first guess at a service's website: `Better Stack` → `betterstack.com`. */
export const guessDomain = (service: string): string =>
  `${service.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`;

/** "Resend" from a search for "resend". Other words keep how you typed them. */
const serviceName = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export function LookupOfficial({
  service: typed,
  domain: given,
  onClose,
  onFound,
}: {
  service: string;
  /** The service's website when Strukt knows it. Otherwise you give it. */
  domain?: string | null;
  onClose: () => void;
  /** It found the official server, checked: the caller shows it. */
  onFound: (server: RegistryServer) => void;
}) {
  const service = serviceName(typed.trim());
  const [domain, setDomain] = useState(given ?? guessDomain(service));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const site =
    domain
      .trim()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '') || 'its website';

  async function lookUp() {
    const b = typeof window !== 'undefined' ? window.strukt : undefined;
    if (!b) return setNote('Open the Strukt app to look it up.');
    setBusy(true);
    setNote(null);
    try {
      const r = await b.write<OfficialLookupResult>('mcp.lookupOfficial', {
        service,
        domain: domain.trim(),
        confirmed: true,
      });
      if (r.server) onFound(r.server);
      else setNote(r.reason ?? `${site} doesn’t say where its MCP server is.`);
    } catch (e) {
      setNote(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      width={480}
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Look up ${service}’s official MCP server`}
      description={`Look up ${service}’s official MCP server on ${site}? This uses a small AI call.`}
      footer={
        <>
          <span style={{ flex: 1 }} />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!domain.trim()} onClick={() => void lookUp()}>
            Look it up
          </Button>
        </>
      }
    >
      <div className={f.flow}>
        {given ? null : (
          <div className={f.field}>
            <Label>{service}’s website</Label>
            <Input aria-label="Website" value={domain} onChange={(e) => setDomain(e.target.value)} />
          </div>
        )}
        <p className={f.note}>
          Strukt reads only {site}’s own pages, then checks what the AI found: the address is on {site}, or
          the package’s code is {service}’s.
        </p>
        {note ? (
          <p className={f.note} role="status">
            {note}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
