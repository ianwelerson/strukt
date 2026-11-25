import { Button, Label, Spinner } from '@strukt/ui-kit';
import { FolderOpen, Plug, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import r from '../settings/Settings.module.css';
import { fixSpaceHooks, hooksMissingText, useHooksProblems } from '../data/hooks';
import { useWorkspace } from '../data/workspace';
import { useUi } from '../store';
import v from '../views/Views.module.css';
import type { IntegrationView } from '../work/types';
import { Req, RequirementRows, useRequirements, type SetupState } from './Onboarding';
import { OtherProjectFolders } from './ProjectFolders';
import s from './Setup.module.css';

interface Health {
  version: string;
  uptimeMs: number;
  pid: number;
}
interface EditorStatus {
  state: string;
  lastError: string | null;
}

const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');
const uptime = (ms: number) => {
  const m = Math.floor(ms / 60_000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

/** Settings › Setup and health: everything Strukt depends on, checked live. */
export function SetupHealth() {
  const { list, screen, error, reload } = useRequirements();
  const [state, setState] = useState<SetupState | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [healthTried, setHealthTried] = useState(false);
  const [editor, setEditor] = useState<EditorStatus | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationView[] | null>(null);
  const open = useUi((st) => st.openDialog);
  const setSection = useUi((st) => st.setSettingsSection);
  const [folderError, setFolderError] = useState<string | null>(null);
  // Back from the AI sign-in dialog: check again, so the row shows what you saved.
  const aiOpen = useUi((st) => st.dialog?.kind === 'aiSignIn');
  const [wasOpen, setWasOpen] = useState(false);
  if (aiOpen !== wasOpen) {
    setWasOpen(aiOpen);
    if (!aiOpen) reload();
  }
  /** Change on the code folder: the folder picker itself, not setup. */
  async function changeFolder() {
    setFolderError(null);
    try {
      const picked = await window.strukt?.chooseCodeFolder();
      // The new default leaves the other list, as the engine does.
      if (picked)
        setState((st) =>
          st
            ? {
                ...st,
                codeFolder: picked.folder,
                projectFolders: (st.projectFolders ?? []).filter((f) => f !== picked.folder),
              }
            : st,
        );
    } catch (e) {
      setFolderError(e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
    }
  }
  function readState() {
    void window
      .strukt!.query<SetupState>('setup.state')
      .then(setState)
      .catch(() => {});
  }
  useEffect(() => {
    const q = window.strukt?.query;
    if (!q) return;
    void window
      .strukt!.query<SetupState>('setup.state')
      .then(setState)
      .catch(() => {});
    void window
      .strukt!.query<Health>('health')
      .then(setHealth)
      .catch(() => {})
      .finally(() => setHealthTried(true));
    void window
      .strukt!.query<EditorStatus>('editor.status')
      .then(setEditor)
      .catch(() => {});
    void window
      .strukt!.query<IntegrationView[]>('integrations.list')
      .then(setIntegrations)
      .catch(() => {});
  }, []);
  if (!window.strukt)
    return <p className={v.desc}>Open Strukt connected to its engine to check its setup.</p>;
  const ai = list?.find((q) => q.id === 'ai');
  return (
    <>
      <p className={v.desc}>
        Everything Strukt depends on, checked live. Fix anything from here or run the full setup again.
      </p>
      <div className={s.actions}>
        <Button icon={<RefreshCw size={14} />} onClick={() => open({ kind: 'setup' })}>
          Run setup again
        </Button>
        <Button icon={<Plus size={14} />} onClick={() => open({ kind: 'addProject' })}>
          Add a project
        </Button>
        <Button variant="ghost" icon={<RefreshCw size={14} />} onClick={reload}>
          Check again
        </Button>
      </div>
      <div className={v.fgroup}>
        <Label>Project folders</Label>
        <div className={v.frow}>
          <div className={v.fl}>
            <b>Default folder for new projects</b>
            <small>New clones and new projects go here. Strukt looks for repos here too.</small>
          </div>
          <span className={s.pathRow}>
            <FolderOpen size={14} aria-hidden="true" />
            <code className={s.path}>{state?.codeFolder ? tilde(state.codeFolder) : 'Not chosen'}</code>
            <Button size="sm" variant="ghost" onClick={() => void changeFolder()}>
              Change
            </Button>
          </span>
        </div>
        {folderError ? <p className={s.err}>{folderError}</p> : null}
        {state ? (
          <OtherProjectFolders className={s.lbl} folders={state.projectFolders ?? []} onChanged={readState} />
        ) : null}
      </div>
      <div className={v.fgroup}>
        <Label>Requirements</Label>
        {error ? (
          <p className={s.err}>{error}</p>
        ) : list ? (
          <div className={`${r.reqs} ${v.flush}`}>
            <RequirementRows list={list.filter((q) => q.id !== 'ai')} screen={screen} />
          </div>
        ) : (
          <p className={r.loading}>
            <Spinner /> Checking…
          </p>
        )}
      </div>
      <div className={v.fgroup}>
        <Label>AI</Label>
        <div className={`${r.reqs} ${v.flush}`}>
          {ai ? (
            <Req
              state={ai.state}
              label="Claude"
              detail={ai.fix ? `${ai.detail} ${ai.fix}` : ai.detail}
              action={
                <Button size="sm" variant="ghost" onClick={() => open({ kind: 'aiSignIn' })}>
                  Change
                </Button>
              }
            />
          ) : (
            <Req state="warn" label="Claude" detail="Checking…" />
          )}
        </div>
      </div>
      <div className={v.fgroup}>
        <Label>Connected resources</Label>
        <div className={`${r.reqs} ${v.flush}`}>
          {(integrations ?? [])
            .filter((i) => i.kind !== 'agent')
            .map((i) => (
              <Req
                key={i.id}
                state={i.state === 'connected' ? 'ok' : 'warn'}
                label={i.displayName}
                detail={
                  i.state === 'connected'
                    ? i.account
                      ? `Connected as ${i.account}`
                      : 'Connected'
                    : i.state === 'needs_login'
                      ? 'Needs you to connect again'
                      : 'Not connected'
                }
                action={
                  <Button size="sm" variant="ghost" onClick={() => setSection('connections')}>
                    {i.state === 'connected' ? 'Change' : 'Connect'}
                  </Button>
                }
              />
            ))}
        </div>
        <div className={s.actions}>
          <Button size="sm" icon={<Plug size={14} />} onClick={() => setSection('connections')}>
            Manage integrations
          </Button>
        </div>
      </div>
      <SpaceHooksGroup />
      <div className={v.fgroup}>
        <Label>Engine</Label>
        <div className={`${r.reqs} ${v.flush}`}>
          <Req
            state={health ? 'ok' : healthTried ? 'missing' : 'warn'}
            label="Daemon"
            detail={
              health
                ? `Running v${health.version}, up ${uptime(health.uptimeMs)}`
                : healthTried
                  ? 'Not reachable'
                  : 'Checking…'
            }
          />
          <Req
            state={editor?.state === 'failed' ? 'missing' : 'ok'}
            label="Editor server"
            detail={
              editor
                ? editor.state === 'failed'
                  ? (editor.lastError ?? "It didn't start")
                  : editor.state === 'running'
                    ? 'Running'
                    : 'Starts when an editor opens'
                : 'Checking…'
            }
          />
        </div>
      </div>
    </>
  );
}

/** Spaces whose git hooks won't run (their hooks folder is missing), each with its fix. Hidden when none. */
function SpaceHooksGroup() {
  const { problems, reload } = useHooksProblems();
  const spaces = useWorkspace((st) => st.spaces);
  const [error, setError] = useState<string | null>(null);
  if (!problems.length) return null;
  const fix = async (spaceId: string) => {
    setError(null);
    try {
      await fixSpaceHooks(spaceId);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
    }
  };
  return (
    <div className={v.fgroup}>
      <Label>Git hooks</Label>
      <div className={`${r.reqs} ${v.flush}`}>
        {problems.map((p) => (
          <Req
            key={p.spaceId}
            state="warn"
            label={spaces.find((sp) => sp.id === p.spaceId)?.title ?? 'A space'}
            detail={
              p.canFix
                ? `${hooksMissingText(p.missing!)}.`
                : `${hooksMissingText(p.missing!)}. Run the project's setup in a terminal in the space.`
            }
            action={
              p.canFix ? (
                <Button size="sm" variant="ghost" onClick={() => void fix(p.spaceId)}>
                  Set up hooks
                </Button>
              ) : undefined
            }
          />
        ))}
      </div>
      {error ? <p className={s.err}>{error}</p> : null}
    </div>
  );
}
