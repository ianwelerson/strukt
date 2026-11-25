/**
 * "Use RESEND_API_KEY from apps/web/.env.local" (UF-009, UF-007): the project's env files that
 * set a variable a server needs, found across the whole repo. Choosing one asks first, then the
 * engine copies the value into the Keychain for that server, once. The value never reaches the
 * window. When no file has it, it says which variable and where it looked.
 */
import { Button } from '@strukt/ui-kit';
import { FileKey } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { EnvLookup } from '../work/mcpTypes';
import f from './mcp.module.css';

export interface EnvOption {
  projectId: string;
  project: string;
  path: string;
  variable: string;
}

export interface EnvLooked {
  project: string;
  files: string[];
}

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** The env files to offer from an engine lookup: set and not empty, at most a few. */
export function envOptionsOf(lookup: EnvLookup | null): { options: EnvOption[]; looked: EnvLooked[] } {
  if (!lookup || !Array.isArray(lookup.projects)) return { options: [], looked: [] };
  return {
    options: lookup.projects
      .flatMap((p) =>
        (p.found ?? [])
          .filter((x) => !x.empty)
          .map((x) => ({ projectId: p.projectId, project: p.name, path: x.path, variable: x.name })),
      )
      .slice(0, 4),
    looked: lookup.projects.map((p) => ({ project: p.name, files: p.looked ?? [] })),
  };
}

/** Asks the engine where a server's variables are set. Nothing in a plain browser. */
export function useEnvLookup(serverId: string, names: string[], projectId?: string | null, skip = false) {
  const [lookup, setLookup] = useState<EnvLookup | null>(null);
  const key = names.join(',');
  useEffect(() => {
    const b = bridge();
    if (!b || typeof b.query !== 'function' || skip) return;
    let live = true;
    const only = names.filter((n) => n.toLowerCase() !== 'authorization');
    void b
      .query<EnvLookup>('mcp.envLookup', {
        id: serverId,
        ...(projectId ? { projectId } : {}),
        ...(only.length ? { names: only } : {}),
      })
      .then((l) => live && setLookup(l))
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, key, projectId, skip]);
  return envOptionsOf(lookup);
}

const fileList = (files: string[]) =>
  files.length > 4 ? `${files.slice(0, 4).join(', ')} and ${files.length - 4} more` : files.join(', ');

export function EnvOffer({
  options,
  looked,
  names,
  serverName,
  onUse,
  disabled,
}: {
  options: EnvOption[];
  looked: EnvLooked[];
  /** The variables it needs, for "isn't set" when no file has one. */
  names: string[];
  serverName: string;
  onUse: (option: EnvOption) => Promise<void>;
  disabled?: boolean;
}) {
  const [asking, setAsking] = useState<EnvOption | null>(null);
  const [busy, setBusy] = useState(false);
  if (!options.length) {
    if (!looked.length) return null;
    const files = looked.flatMap((l) => l.files);
    const wanted = names.filter((n) => n.toLowerCase() !== 'authorization');
    const what = wanted.length ? wanted.join(' or ') : `${serverName}'s key`;
    return (
      <p className={f.note} role="status">
        {files.length
          ? `${what} isn't set in the project's env files. Looked in ${fileList(files)}.`
          : `No env files in ${looked.map((l) => l.project).join(', ')}, so ${what} isn't set there.`}{' '}
        Paste it below. It stays in your Keychain for {serverName}.
      </p>
    );
  }
  if (asking)
    return (
      <div className={f.envAsk} role="group" aria-label="Use the value from the env file">
        <p className={f.why}>
          Copy <code>{asking.variable}</code> from <code>{asking.path}</code> into your Keychain for{' '}
          {serverName}? Strukt reads the file once, now. Changing the file later changes nothing here.
        </p>
        <div className={f.acts}>
          <Button
            size="sm"
            variant="primary"
            loading={busy}
            onClick={() => {
              setBusy(true);
              void onUse(asking).finally(() => {
                setBusy(false);
                setAsking(null);
              });
            }}
          >
            Copy to Keychain and check
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  return (
    <div className={f.envOffer}>
      {options.map((o) => (
        <Button
          key={`${o.projectId}:${o.path}:${o.variable}`}
          size="sm"
          icon={<FileKey size={14} />}
          disabled={disabled}
          onClick={() => setAsking(o)}
        >
          Use {o.variable} from {o.path}
        </Button>
      ))}
      <span className={f.note}>Or paste it below.</span>
    </div>
  );
}
