/**
 * Adding a server a dashboard or a chat needs, from wherever it shows: the repo's waiting entry
 * (Review and add) or the MCP Registry (Add server…). Both open the one add flow, which shows
 * exactly what runs and asks first.
 */
import { useState, type ReactNode } from 'react';
import { errorText } from '../home/useHome';
import { AddMcpServer, knownFromRegistry, type KnownServer } from '../mcp/AddMcpServer';
import type { RegistryServer, RepoServerPending } from '../work/mcpTypes';
import { findRecommended } from '../work/useMcp';

/**
 * The service's official server, with what the registry says about its secrets. Null when none
 * is official: you pick a third-party one yourself (ADR 0040).
 */
export async function registryAddFor(
  search: string,
  official?: RegistryServer | null,
): Promise<KnownServer | null> {
  const best = await findRecommended(search, official);
  const install = best?.installs[0];
  if (!best || !install) return null;
  return knownFromRegistry(best, install);
}

/** Opens the repo review or the registry add, and renders the dialog that is open. */
export function useAddServer(
  projectId: string | null,
  projectName: string,
  pending: RepoServerPending[],
  onDone: () => void,
): {
  openRepo: (key: string) => void;
  openAdd: (search: string) => Promise<void>;
  error: string | null;
  dialog: ReactNode;
} {
  const [repo, setRepo] = useState<RepoServerPending | null>(null);
  const [adding, setAdding] = useState<KnownServer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openRepo = (key: string) => {
    const p = pending.find((x) => x.key === key);
    if (p) setRepo(p);
    else setError(`The repo's .strukt/mcp.json has no ${key} waiting. Open Connections to add it.`);
  };
  const openAdd = async (search: string) => {
    setError(null);
    try {
      const found = window.strukt ? await registryAddFor(search) : null;
      if (found) setAdding(found);
      else setError(`Strukt knows no official server for ${search}. Pick one in Settings › Connections.`);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const done = () => {
    setRepo(null);
    setAdding(null);
    onDone();
  };
  const dialog =
    repo || adding ? (
      <AddMcpServer
        {...(projectId ? { projectId } : {})}
        projectName={projectName}
        {...(repo ? { repo } : {})}
        {...(adding ? { known: adding } : {})}
        onClose={() => {
          setRepo(null);
          setAdding(null);
        }}
        onDone={done}
      />
    ) : null;
  return { openRepo, openAdd, error, dialog };
}
