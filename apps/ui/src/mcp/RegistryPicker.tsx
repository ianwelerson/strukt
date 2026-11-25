/**
 * The search at the top of Add an MCP server: the MCP Registry, as Discover searches it
 * (official servers first, each with who publishes it). Picking one fills the form below.
 */
import { Label, SearchField, ServiceLogo } from '@strukt/ui-kit';
import { useEffect, useRef, useState } from 'react';
import type { InstallOption, RegistryServer } from '../work/mcpTypes';
import { searchRegistry } from '../work/useMcp';
import { NameWithBadge, OriginLabel } from './McpOrigin';
import { siteOf } from './siteOf';
import f from './mcp.module.css';

/** Results shown at most: the list stays short, the search narrows it. */
const SHOWN = 6;

/** The way to run a result the form starts from: an address over HTTP first, then the rest. */
export const preferredInstall = (r: RegistryServer): InstallOption | undefined =>
  r.installs.find((i) => i.transport === 'http') ?? r.installs[0];

export function RegistryPicker({
  picked,
  onPick,
}: {
  /** The result the form was filled from. */
  picked: string | null;
  onPick: (server: RegistryServer, install: InstallOption) => void;
}) {
  const [text, setText] = useState('');
  const [results, setResults] = useState<RegistryServer[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef('');
  useEffect(() => () => clearTimeout(timer.current), []);

  const run = async (q: string) => {
    latest.current = q;
    setSearching(true);
    try {
      const found = await searchRegistry(q, SHOWN * 2);
      if (latest.current === q) {
        setResults(found.filter((r) => preferredInstall(r)).slice(0, SHOWN));
        setError(null);
      }
    } catch (e) {
      if (latest.current === q) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (latest.current === q) setSearching(false);
    }
  };
  const onText = (q: string) => {
    setText(q);
    clearTimeout(timer.current);
    if (!q.trim()) {
      latest.current = '';
      setResults(null);
      setSearching(false);
      return;
    }
    timer.current = setTimeout(() => void run(q.trim()), 300);
  };

  return (
    <div className={f.picker}>
      <Label>Find it in the MCP Registry</Label>
      <SearchField
        label="Search the MCP Registry"
        placeholder="Search the MCP Registry, like neon or sentry"
        value={text}
        onChange={(e) => onText(e.target.value)}
      />
      {error ? (
        <p className={f.err} role="alert">
          {error}
        </p>
      ) : results === null ? (
        <p className={f.note}>Official servers come first. Pick one to fill in the form.</p>
      ) : results.length === 0 ? (
        <p className={f.note} role="status">
          {searching ? 'Searching…' : `Nothing in the registry matches “${text.trim()}”. Fill it in below.`}
        </p>
      ) : (
        <div className={f.pickList} role="group" aria-label="Registry results">
          {results.map((r) => {
            const install = preferredInstall(r)!;
            const name = r.title || r.name;
            return (
              <button
                key={r.name}
                type="button"
                className={f.pickRow}
                aria-pressed={picked === r.name}
                aria-label={`Use ${name}`}
                onClick={() => onPick(r, install)}
              >
                <ServiceLogo name={name} hints={[r.name]} site={siteOf(r)} size={24} decorative />
                <span className={f.pickText}>
                  <span className={f.pickName}>
                    <NameWithBadge name={<b>{name}</b>} origin={r.origin} />
                  </span>
                  <small>
                    {r.origin && !r.origin.official ? <OriginLabel origin={r.origin} /> : install.command}
                  </small>
                </span>
                <span className={f.pickUse}>{picked === r.name ? 'Filled in' : 'Use'}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
