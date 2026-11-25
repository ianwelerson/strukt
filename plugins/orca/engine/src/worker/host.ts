// Strukt's host seam (@strukt/host) on Orca: what the core's services need from where they run,
// made of Orca's plugin API and the macOS tools. The governor reads the machine through it, and
// more of the engine moves onto it as the core's services do (build plan D35.6).
import type { Host, HostAgents, HostSettings, HostStore, HostWorkspace, HostWorkspaces } from '@strukt/host';
import type { OrcaWorkerApi } from 'orca/worker';
import type { MacTools } from './macos';

type Json = Parameters<OrcaWorkerApi['storage']['set']>[1];

export interface OrcaHostOptions {
  /** The terminal an agent of a workspace runs in, as the engine last heard. */
  terminalOf: (workspaceId: string) => string | undefined;
}

export function orcaHost(orca: OrcaWorkerApi, mac: MacTools, o: OrcaHostOptions): Host {
  const store = (api: OrcaWorkerApi['storage'] | OrcaWorkerApi['secrets']): HostStore => ({
    get: async <T>(key: string) => ((await api.get(key)) ?? undefined) as T | undefined,
    set: (key, value) => api.set(key, value as Json & string),
    delete: (key) => api.delete(key),
  });

  const workspaces: HostWorkspaces = {
    async list() {
      const { workspaces } = await orca.host.call('workspace.list', { includeStatus: true });
      return workspaces.map((w): HostWorkspace => ({
        id: w.id,
        name: w.name,
        projectId: w.projectId ?? null,
        path: w.path,
        branch: w.branch,
        ...(w.status?.state === 'working' ? { agent: 'working' as const } : {}),
      }));
    },
    async projects() {
      const { projects } = await orca.host.call('project.list');
      return projects.filter((p) => !p.hidden).map((p) => ({ id: p.id, name: p.name, path: p.path }));
    },
    async create(input) {
      const r = await orca.host.call('workspace.create', {
        projectId: input.projectId,
        name: input.name,
        ...(input.base ? { baseBranch: input.base } : {}),
        ...(input.agent ? { agent: input.agent, ...(input.prompt ? { prompt: input.prompt } : {}) } : {}),
        open: false,
      });
      return { id: r.workspaceId };
    },
    async open(workspaceId) {
      await orca.host.call('workspace.open', { workspaceId });
    },
  };

  const send = async (workspaceId: string, text: string, enter: boolean) => {
    const terminalId = o.terminalOf(workspaceId);
    if (!terminalId) return false;
    const r = await orca.host
      .call('terminal.sendText', { terminalId, text, enter })
      .catch(() => ({ accepted: false }));
    return r.accepted;
  };
  const agents: Pick<HostAgents, 'send' | 'interrupt'> = {
    send: (workspaceId, text) => send(workspaceId, text, true),
    // Esc stops the running turn in the agents Orca starts. The session stays.
    async interrupt(workspaceId) {
      if (!(await send(workspaceId, '\u001b', false))) throw new Error('No terminal known for that agent.');
    },
  };

  const settings: HostSettings = {
    get: (key) => orca.settings.get(key),
    set: (key, value) => orca.settings.set(key, value as Json),
    onChange: (listener) => {
      const d = orca.settings.onDidChange(() => listener());
      return () => d.dispose();
    },
  };

  return {
    name: 'Orca',
    workspaces,
    // Launching agents and hearing their state stay in the engine's hooks and events for now.
    agents: agents as HostAgents,
    storage: store(orca.storage),
    secrets: undefined,
    settings,
    notify: (title, body) =>
      void orca.host.call('notifications.show', { title, body }).catch(() => undefined),
    machine: mac,
    log: (m) => orca.log(m),
  };
}
