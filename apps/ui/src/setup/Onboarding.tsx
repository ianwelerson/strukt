import appIconUrl from '@strukt/brand/app-icon.svg?url';
import markUrl from '@strukt/brand/mark.svg?url';
import {
  COMPLEXITY_HINT,
  COMPLEXITY_LABEL,
  COMPLEXITY_LEVELS,
  DEFAULT_FEATURES,
  EXPERIENCE_HINT,
  EXPERIENCE_LABEL,
  EXPERIENCE_MODES,
  FEATURES,
  isFeatureOn,
  type ExperienceMode,
} from '@strukt/shared/browser';
import {
  Button,
  Card,
  Dialog,
  Input,
  Label,
  Segmented,
  Select,
  ServiceLogo,
  Spinner,
  Toggle,
  Wizard,
  WizardFooter,
} from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { Check, FolderOpen, KeyRound, RefreshCw, Terminal, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RepoInspection } from '../data/workspace';
import { Row } from '../settings/CatalogForm';
import { CliLinkRow } from '../settings/CliLink';
import { ConnectClaudeRow, useClaudeConnection } from './ConnectClaude';
import { useEditorImport } from '../settings/EditorImport';
import { ThemeOffer } from '../settings/ThemeOffer';
import { useTheme } from '../settings/ThemePicker';
import r from '../settings/Settings.module.css';
import { useWorkspace } from '../data/workspace';
import { applyPrefs, usePrefs } from '../data/prefs';
import { useUi } from '../store';
import { SignInLinkNote, useConnect } from '../work/Integrations';
import type { IntegrationView } from '../work/types';
import { DefaultAgentSuggestion } from '../work/DefaultAgentSuggestion';
import { useWork } from '../work/useWork';
import { OtherProjectFolders } from './ProjectFolders';
import s from './Setup.module.css';
import { TrackerLinks } from './TrackerLinks';

/** The app's setup steps, as in the mock, with Features before Connections. */
export const SETUP_STEPS = [
  { id: 'welcome', label: 'Welcome' },
  { id: 'mode', label: 'How you build' },
  { id: 'folder', label: 'Code folder' },
  { id: 'reqs', label: 'Requirements' },
  { id: 'ai', label: 'AI provider' },
  { id: 'features', label: 'Features' },
  { id: 'conn', label: 'Connections' },
  { id: 'mcp', label: 'MCP servers' },
  { id: 'editor', label: 'Editor' },
  { id: 'cli', label: 'Command line' },
  { id: 'first', label: 'First project' },
  { id: 'done', label: 'Done' },
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number]['id'];

/**
 * The steps that apply: Connections only when a feature you kept uses one (Work or Code Review).
 * A Vibe coder skips the editor import and the command line.
 */
export const setupSteps = (features: Parameters<typeof isFeatureOn>[0], mode: ExperienceMode = 'developer') =>
  SETUP_STEPS.filter(
    (x) =>
      (x.id !== 'conn' || isFeatureOn(features, 'work') || isFeatureOn(features, 'reviews')) &&
      (mode !== 'vibe' || (x.id !== 'editor' && x.id !== 'cli')),
  );

export interface Requirement {
  id: string;
  label: string;
  state: 'ok' | 'warn' | 'missing';
  detail: string;
  fix?: string;
  required: boolean;
  action?: 'gh-auth-login' | 'gh-install';
}

export interface SetupState {
  done: boolean;
  completedAt: number;
  codeFolder: string;
  /** The other folders Strukt looks for projects in. */
  projectFolders?: string[];
  suggestedFolder: string;
  projects: number;
}

export interface FoundMcp {
  source: 'claude-code' | 'claude-desktop' | 'vscode';
  sourceLabel: string;
  sourcePath: string;
  name: string;
  id: string;
  config:
    { transport: 'stdio'; command: string; args: string[] } | { transport: 'http' | 'sse'; url: string };
  secrets: string[];
  unresolved: string[];
  added: boolean;
  category: string;
  problem?: string;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');
const commandOf = (c: FoundMcp['config']) =>
  c.transport === 'stdio' ? [c.command, ...c.args].join(' ') : `${c.url} (${c.transport})`;

/** One checked row: a round mark, what it is, and an optional action. */
export function Req({
  state,
  label,
  detail,
  action,
}: {
  state: 'ok' | 'warn' | 'missing';
  label: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={r.req}>
      <span
        className={clsx(r.rq, state === 'ok' ? r.ok : state === 'warn' ? r.warn : s.bad)}
        aria-label={state === 'ok' ? 'Ready' : state === 'warn' ? 'Needs a look' : 'Missing'}
      >
        {state === 'ok' ? <Check size={12} /> : state === 'warn' ? '!' : <X size={12} />}
      </span>
      <span className={r.rqt}>
        <b>{label}</b>
        {detail ? <small>{detail}</small> : null}
      </span>
      {action}
    </div>
  );
}

/** Requirements and macOS permissions, for setup and Settings › Setup and health. */
export function useRequirements(): {
  list: Requirement[] | null;
  screen: string | null;
  /** Why the check didn't run: no engine, or its own error. */
  error: string | null;
  reload: () => void;
} {
  const [list, setList] = useState<Requirement[] | null>(null);
  const [screen, setScreen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  // Coming back from Terminal or System Settings checks again by itself.
  useEffect(() => {
    let last = Date.now();
    const onFocus = () => {
      if (Date.now() - last < 1500) return;
      last = Date.now();
      setN((x) => x + 1);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  useEffect(() => {
    void window.strukt
      ?.query<Requirement[]>('setup.requirements')
      .then(setList)
      .catch((e: unknown) =>
        setError(
          `Couldn't check this Mac: ${e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e)}`,
        ),
      );
    void window.strukt
      ?.permissions()
      .then((p) => setScreen(p.screen))
      .catch(() => setScreen(null));
  }, [n]);
  return {
    list,
    screen,
    error: window.strukt ? error : 'Open the Strukt app to check this Mac.',
    reload: () => {
      setError(null);
      setList(null);
      setN((x) => x + 1);
    },
  };
}

const ACTION_LABEL = { 'gh-auth-login': 'Sign in…', 'gh-install': 'Install…' } as const;
const ACTION_HINT = {
  'gh-auth-login': 'Terminal opens on gh auth login. Finish there, then come back.',
  'gh-install': 'Terminal opens and installs the GitHub CLI with Homebrew, then signs in.',
} as const;

export function RequirementRows({ list, screen }: { list: Requirement[]; screen: string | null }) {
  const [asked, setAsked] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const run = (key: string, fn: () => Promise<void> | undefined) => {
    setError(null);
    setAsked((a) => ({ ...a, [key]: true }));
    void fn()?.catch((e: unknown) => setError(errorText(e)));
  };
  return (
    <>
      {list.map((q) => (
        <Req
          key={q.id}
          state={q.state}
          label={q.label}
          detail={
            asked[q.id] && q.action && q.state !== 'ok'
              ? ACTION_HINT[q.action]
              : q.fix
                ? `${q.detail} ${q.fix}`
                : q.detail
          }
          action={
            q.action && q.state !== 'ok' && window.strukt?.openTerminal ? (
              <Button
                size="sm"
                icon={<Terminal size={14} />}
                onClick={() => run(q.id, () => window.strukt?.openTerminal(q.action!))}
              >
                {ACTION_LABEL[q.action]}
              </Button>
            ) : null
          }
        />
      ))}
      {screen && screen !== 'unknown' ? (
        <Req
          state={screen === 'granted' ? 'ok' : 'warn'}
          label="Screen Recording"
          detail={
            screen === 'granted'
              ? 'Allowed'
              : asked.screen
                ? 'Turn on Strukt in the list, then quit and reopen Strukt so macOS applies it.'
                : 'Optional. Lets evidence take full-resolution screenshots.'
          }
          action={
            screen === 'granted' ? null : (
              <Button
                size="sm"
                onClick={() => run('screen', () => window.strukt?.openPrivacySettings('screen'))}
              >
                Open System Settings
              </Button>
            )
          }
        />
      ) : null}
      {error ? <p className={s.err}>{error}</p> : null}
    </>
  );
}

/** First-run setup. Opens by itself on a new Mac; Settings › Setup and health runs it again. */
export function Onboarding() {
  const kind = useUi((st) => st.dialog?.kind);
  if (kind === 'setup') return <OnboardingWizard />;
  if (kind === 'aiSignIn') return <AiSignInDialog />;
  return null;
}

/**
 * Change in Setup and health and on the Claude card: setup's AI step alone, in a dialog of its
 * own. Save does what Continue does in setup, then closes.
 */
function AiSignInDialog() {
  const close = () => useUi.getState().openDialog(null);
  const aiRef = useStepContinue();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  async function save() {
    if (!aiRef.run.current) return close();
    setBusy(true);
    const ok = await aiRef.run.current().finally(() => setBusy(false));
    if (ok) close();
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => (o || busy ? undefined : close())}
      title="AI provider"
      description="Strukt works with Claude. Choose how it signs in."
      width={640}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <AiStep done={saved} onSaved={setSaved} continueRef={aiRef} verb="Save" />
    </Dialog>
  );
}

/** What setup did, kept while project setup is open over it, so its summary still knows. */
const progress = { aiDone: null as string | null, mcpAdded: 0, imported: false };

type FolderScan = { folder: string; repos: { name: string; path: string; projects?: number }[] };

function OnboardingWizard() {
  const close = () => useUi.getState().openDialog(null);
  const reopenAt = useUi((st) => (st.dialog?.kind === 'setup' ? st.dialog.step : undefined));
  const configSpaceId = useUi((st) => (st.dialog?.kind === 'setup' ? st.dialog.configSpaceId : undefined));
  const [step, setStep] = useState<SetupStep>(reopenAt ?? 'welcome');
  const [state, setState] = useState<SetupState | null>(null);
  const [folder, setFolder] = useState<FolderScan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [aiDone, setAiDoneState] = useState<string | null>(progress.aiDone);
  const [mcpAdded, setMcpAdded] = useState(progress.mcpAdded);
  const [imported, setImported] = useState(progress.imported);
  const setAiDone = (text: string) => setAiDoneState((progress.aiDone = text));
  const editorImport = useEditorImport(() => setImported((progress.imported = true)));
  const features = useUi((st) => st.features);
  const mode = usePrefs((st) => st.mode);
  const savedName = usePrefs((st) => st.name);
  const [name, setName] = useState(savedName);
  const steps = setupSteps(features, mode);
  const index = steps.findIndex((x) => x.id === step);
  const last = step === 'done';

  useEffect(() => {
    void window.strukt
      ?.query<SetupState>('setup.state')
      .then(setState)
      .catch(() => {});
    // A code folder chosen before (or in an earlier run of setup) shows its repos right away.
    void window.strukt
      ?.codeRepos?.()
      .then((found) => found && setFolder(found))
      .catch(() => {});
  }, []);

  // What is already set up, for the Done summary when setup runs again.
  const [saved, setSaved] = useState<{ ai: string | null; mcp: number; editor: boolean } | null>(null);
  useEffect(() => {
    if (step !== 'done' || !window.strukt) return;
    const api = window.strukt;
    void Promise.all([
      api.query<Requirement[]>('setup.requirements').catch(() => [] as Requirement[]),
      api.query<unknown[]>('mcp.list').catch(() => [] as unknown[]),
      api.query<{ last: unknown }>('editor.importPreview').catch(() => ({ last: null })),
    ]).then(([reqs, servers, preview]) => {
      const ai = reqs.find((q) => q.id === 'ai');
      setSaved({
        ai: ai?.state === 'ok' ? ai.detail : null,
        mcp: servers.length,
        editor: Boolean(preview.last),
      });
    });
  }, [step]);

  async function finish(then?: () => void) {
    setBusy(true);
    try {
      await window.strukt?.write('setup.finish', {});
      close();
      then?.();
      if (!then)
        useUi.getState().go({ view: isFeatureOn(useUi.getState().features, 'home') ? 'home' : 'settings' });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function chooseFolder() {
    setError(undefined);
    setBusy(true);
    try {
      const picked = await window.strukt?.chooseCodeFolder();
      if (picked) setFolder((await window.strukt!.codeRepos()) ?? picked);
      if (picked) readFolders();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  /** After a folder was added or removed: the folders and their repos again. */
  function readFolders() {
    void window.strukt
      ?.query<SetupState>('setup.state')
      .then(setState)
      .catch(() => {});
    void window.strukt
      ?.codeRepos?.()
      .then((found) => found && setFolder(found))
      .catch(() => {});
  }

  /** Uses the suggested folder without the folder dialog. */
  async function takeSuggested() {
    setError(undefined);
    setBusy(true);
    try {
      if (!(await window.strukt!.useSuggestedFolder())) return;
      const found = await window.strukt!.codeRepos();
      if (found) setFolder(found);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function setUpRepo(path: string) {
    setError(undefined);
    setBusy(true);
    try {
      const found = (await window.strukt?.inspectRepo(path)) as RepoInspection;
      // Project setup opens over setup: Cancel comes back here, adding goes on to Done.
      useUi.getState().openDialog({ kind: 'addProject', found, fromSetup: true });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const repos = folder?.repos ?? [];
  const suggested = state ? state.codeFolder || state.suggestedFolder : null;
  const home = isFeatureOn(features, 'home');
  const HEADINGS: Partial<Record<SetupStep, [string, ReactNode]>> = {
    mode: [
      'How do you build?',
      'This shapes what Strukt shows you. You can change it later in Settings › General.',
    ],
    folder:
      mode === 'vibe'
        ? [
            'Where should your projects live?',
            'A folder on this Mac for your projects. Each project is a repository: a folder that keeps your code and its history.',
          ]
        : ['Where is your code?', 'Strukt finds your git repos here and leaves them as they are.'],
    reqs: ['Requirements', 'Checked on this Mac. Strukt asks before it installs anything.'],
    ai: ['AI provider', 'Strukt works with Claude. Choose how it signs in.'],
    features: [
      'What do you want to use?',
      'Turn off what you don’t need. You can change this in Settings › Features.',
    ],
    conn: ['Connections', 'Optional. Connect only what you use.'],
    mcp: [
      'MCP servers on this Mac',
      'Found in other apps’ settings. Check the ones you want, and they are added when you continue.',
    ],
    editor: ['Editor', 'Strukt uses VS Code’s editor. Bring your setup over.'],
    cli: ['Command line', 'Use Strukt from a terminal with the strukt command.'],
    first: ['Add your first project', 'Pick a repo to set up.'],
  };
  const heading = HEADINGS[step];

  // Steps that act when you press Continue: MCP servers brings in what you checked.
  const mcpRef = useStepContinue();
  const aiRef = useStepContinue();

  const body: Record<SetupStep, ReactNode> = {
    welcome: (
      <div className={s.hero}>
        <img className={s.appIcon} src={appIconUrl} alt="" />
        <h2>Welcome to Strukt</h2>
        <p>
          Spaces for every piece of work, an engine that respects your Mac&apos;s memory, and a Home chat that
          runs it all. Setup takes about five minutes, and you can change everything later.
        </p>
        <div className={s.nameField}>
          <Label>What should Strukt call you?</Label>
          <Input
            aria-label="What should Strukt call you?"
            value={name}
            maxLength={40}
            autoComplete="given-name"
            placeholder="Your first name, optional"
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
    ),
    folder: (
      <>
        <Label className={s.lblTop}>Default folder for new projects</Label>
        <div className={s.pathRow}>
          <FolderOpen size={16} aria-hidden="true" />
          <code className={s.path}>{tilde(folder?.folder ?? suggested ?? 'No folder chosen')}</code>
          {!folder && suggested ? <span className={s.tag}>Suggested</span> : null}
          {!folder && suggested ? (
            <Button size="sm" variant="primary" loading={busy} onClick={() => void takeSuggested()}>
              Use this folder
            </Button>
          ) : null}
          <Button size="sm" loading={busy && !!folder} onClick={() => void chooseFolder()}>
            {folder || suggested ? 'Choose another…' : 'Choose…'}
          </Button>
        </div>
        {folder ? (
          <>
            <Label className={s.lbl}>
              {repos.length
                ? `Found ${repos.length} repo${repos.length === 1 ? '' : 's'}`
                : 'No git repos here'}
            </Label>
            {repos.length ? (
              <Card className={r.reqs}>
                {repos.map((repo) => (
                  <div key={repo.path} className={s.row}>
                    <span className={s.repoIcon} aria-hidden="true">
                      {repo.name.slice(0, 1).toUpperCase()}
                    </span>
                    <span className={r.rqt}>
                      <b>{repo.name}</b>
                      <small>{tilde(repo.path)}</small>
                    </span>
                  </div>
                ))}
              </Card>
            ) : (
              <p className={s.mut}>Choose the folder that holds your repos, like ~/Code.</p>
            )}
            <OtherProjectFolders
              className={s.lbl}
              folders={state?.projectFolders ?? []}
              onChanged={readFolders}
            />
          </>
        ) : (
          <p className={s.mut}>
            {suggested ? 'Use it, or choose another.' : 'Choose the folder that holds your repos.'}
          </p>
        )}
      </>
    ),
    reqs: <RequirementsStep />,
    ai: <AiStep done={aiDone} onSaved={setAiDone} continueRef={aiRef} />,
    mode: <ModeStep />,
    features: <FeaturesStep />,
    conn: <ConnectionsStep />,
    mcp: <McpStep continueRef={mcpRef} onAdded={(n) => setMcpAdded((x) => (progress.mcpAdded = x + n))} />,
    editor: <EditorStep content={editorImport.content} action={null} />,
    cli: (
      <>
        <Card className={r.reqs}>
          <CliLinkRow layout="check" />
        </Card>
        <Label className={s.lbl}>Try it</Label>
        <Card className={r.reqs}>
          {(
            [
              ['strukt status', 'What is running and what waits for you'],
              ['strukt spaces list', 'Your spaces and their state'],
              ['strukt tui', 'A dashboard in the terminal'],
            ] as const
          ).map(([cmd, what]) => (
            <div key={cmd} className={s.row}>
              <code className={s.cmd}>{cmd}</code>
              <span className={s.mut}>{what}</span>
            </div>
          ))}
        </Card>
      </>
    ),
    first: (
      <>
        {repos.length ? (
          <Card className={r.reqs}>
            {repos.map((repo) => (
              <div key={repo.path} className={s.row}>
                <span className={s.repoIcon} aria-hidden="true">
                  {repo.name.slice(0, 1).toUpperCase()}
                </span>
                <span className={r.rqt}>
                  <b>{repo.name}</b>
                  <small>
                    {tilde(repo.path)}
                    {repo.projects ? `, ${repo.projects} project${repo.projects === 1 ? '' : 's'} added` : ''}
                  </small>
                </span>
                <Button size="sm" disabled={busy} onClick={() => void setUpRepo(repo.path)}>
                  {repo.projects ? 'Add more…' : 'Set up…'}
                </Button>
              </div>
            ))}
          </Card>
        ) : (
          <p className={s.mut}>
            No repos found yet. Go back to Code folder, or add one later with Add a project in the sidebar.
          </p>
        )}
      </>
    ),
    done: (
      <div className={s.hero}>
        <img className={s.appIcon} src={appIconUrl} alt="" />
        <h2>You&apos;re set</h2>
        <p>Everything here can be changed in Settings, and Settings › Setup and health runs this again.</p>
        <Card className={clsx(r.reqs, s.summary)}>
          <Req
            state={folder ? 'ok' : 'warn'}
            label="Code folder"
            detail={folder ? `${tilde(folder.folder)}, ${repos.length} repos` : 'Not chosen'}
          />
          <Req
            state={aiDone || saved?.ai ? 'ok' : 'warn'}
            label="AI"
            detail={aiDone ?? saved?.ai ?? 'Not set up'}
          />
          <Req
            state={mcpAdded || saved?.mcp ? 'ok' : 'warn'}
            label="MCP servers"
            detail={mcpAdded ? `${mcpAdded} added` : saved?.mcp ? `${saved.mcp} set up` : 'None added'}
          />
          {steps.some((x) => x.id === 'editor') ? (
            <Req
              state={imported || saved?.editor ? 'ok' : 'warn'}
              label="Editor"
              detail={imported || saved?.editor ? 'Imported from VS Code' : 'Not imported'}
            />
          ) : null}
          {configSpaceId ? (
            <Req
              state="warn"
              label="Project config"
              detail="In the config space, for you to commit"
              action={
                <Button
                  size="sm"
                  onClick={() =>
                    void finish(
                      () =>
                        void useWorkspace
                          .getState()
                          .load()
                          .then(() => useUi.getState().go({ space: configSpaceId })),
                    )
                  }
                >
                  Open space
                </Button>
              }
            />
          ) : null}
        </Card>
      </div>
    ),
  };

  async function next() {
    if (last) return void finish();
    setError(undefined);
    if (step === 'welcome' && name.trim() !== savedName) {
      const value = name.trim().slice(0, 40);
      applyPrefs({ 'you.name': value });
      void window.strukt
        ?.write('settings.set', { key: 'you.name', value, scope: { scope: 'global' } })
        .catch(() => {});
    }
    if (step === 'ai' && aiRef.run.current) {
      setBusy(true);
      const ok = await aiRef.run.current().finally(() => setBusy(false));
      if (!ok) return;
    }
    if (step === 'mcp' && mcpRef.run.current) {
      setBusy(true);
      const ok = await mcpRef.run.current().finally(() => setBusy(false));
      if (!ok) return;
    }
    if (step === 'editor' && editorImport.selected > 0 && !imported) {
      setBusy(true);
      const ok = await editorImport.run().finally(() => setBusy(false));
      if (!ok) return;
    }
    setStep(steps[index + 1]!.id);
  }

  const continueLabel =
    step === 'welcome'
      ? 'Get started'
      : step === 'mcp' && mcpRef.count > 0
        ? `Add ${mcpRef.count} and continue`
        : step === 'editor' && editorImport.selected > 0 && !imported
          ? 'Import and continue'
          : 'Continue';

  return (
    <Wizard
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title="Set up Strukt"
      icon={<img className={s.mark} src={markUrl} alt="" />}
      closeLabel="Finish later"
      steps={steps}
      step={step}
      onStep={setStep}
      busy={busy}
      note="Run setup again any time from Settings › Setup and health."
      heading={
        heading ? (
          <>
            <h3>{heading[0]}</h3>
            <p>{heading[1]}</p>
          </>
        ) : undefined
      }
      footer={
        <WizardFooter
          {...(index > 0 ? { onBack: () => setStep(steps[index - 1]!.id) } : {})}
          backDisabled={busy}
          next={{
            label: last ? (home ? 'Open Home' : 'Finish') : continueLabel,
            onClick: () => void next(),
            loading: busy,
          }}
        />
      }
    >
      {body[step]}
      {error ? (
        <p className={s.err} role="alert">
          {error}
        </p>
      ) : null}
    </Wizard>
  );
}

function EditorStep({ content, action }: { content: ReactNode; action: ReactNode }) {
  // First run: your VS Code theme, offered before the rest of the import (ADR 0036).
  const theme = useTheme();
  return (
    <>
      {theme.state?.offer ? <ThemeOffer state={theme.state} onApplied={theme.apply} /> : null}
      {content}
      {action ? <div className={s.actions}>{action}</div> : null}
    </>
  );
}

function RequirementsStep() {
  const { list, screen, error, reload } = useRequirements();
  return (
    <>
      <div className={s.stepBar}>
        <span className={s.mut}>
          {list
            ? list.some((q) => q.required && q.state === 'missing')
              ? 'Fix the ones marked required to go on.'
              : 'Everything required is here.'
            : ''}
        </span>
        <Button size="sm" variant="ghost" icon={<RefreshCw size={14} />} onClick={reload}>
          Check again
        </Button>
      </div>
      {error ? (
        <p className={s.err}>{error}</p>
      ) : list ? (
        <Card className={r.reqs}>
          <RequirementRows list={list.filter((q) => q.id !== 'ai')} screen={screen} />
        </Card>
      ) : (
        <p className={r.loading}>
          <Spinner /> Checking…
        </p>
      )}
    </>
  );
}

interface ClaudeCliState {
  installed: boolean;
  loggedIn: boolean;
  method: string | null;
  plan: string | null;
  unknown?: boolean;
}

const planLabel = (plan: string | null) =>
  plan ? `Claude ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : 'your Claude plan';

function AiStep({
  done,
  onSaved,
  continueRef,
  verb = 'Continue',
}: {
  done: string | null;
  onSaved: (text: string) => void;
  continueRef: StepContinue;
  /** The button that saves: Continue in setup, Save in its own dialog. */
  verb?: string;
}) {
  const [kind, setKind] = useState<'api_key' | 'claude_cli'>('api_key');
  /** What is saved now: shown again when you come back to this step. */
  const [saved, setSaved] = useState<'api_key' | 'claude_cli' | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [ready, setReady] = useState<Requirement | null>(null);
  const [cli, setCli] = useState<ClaudeCliState | null>(null);
  const [asked, setAsked] = useState(false);
  const touched = useRef(false);
  const conn = useClaudeConnection();
  const checkCli = () =>
    void window.strukt
      ?.query<ClaudeCliState>('setup.claudeCli')
      .then(setCli)
      .catch(() => setCli({ installed: false, loggedIn: false, method: null, plan: null }));
  useEffect(() => {
    void window.strukt
      ?.query<Requirement[]>('setup.requirements')
      .then((list) => setReady(list.find((q) => q.id === 'ai') ?? null))
      .catch(() => {});
    void window.strukt
      ?.query<Record<string, unknown>>('settings.get', {})
      .then((st) => {
        const mode = st['ai.claudeAuth'] === 'claude_cli' ? 'claude_cli' : 'api_key';
        setSaved(mode);
        // Your saved choice, unless you picked one while it loaded.
        if (!touched.current) setKind(mode);
      })
      .catch(() => {});
    checkCli();
    // Back from Terminal: check the CLI again.
    window.addEventListener('focus', checkCli);
    return () => window.removeEventListener('focus', checkCli);
  }, []);

  /** Continue saves what you chose: the key you typed, or the Claude CLI login. */
  async function apply(): Promise<boolean> {
    setError(undefined);
    setBusy(true);
    try {
      if (kind === 'api_key') {
        if (!key.trim()) return true;
        const result = await window.strukt!.write<{ models: string[]; checked: boolean }>('setup.saveAiKey', {
          key: key.trim(),
        });
        setKey('');
        setSaved('api_key');
        const models = !result.checked
          ? 'Anthropic couldn’t be reached to check it. The first chat will'
          : result.models.length
            ? `${result.models.length} Claude models available`
            : 'Key works';
        onSaved(`Claude: API key saved in your Keychain. ${models}`);
        return true;
      }
      if (!(saved === 'claude_cli' && cli?.loggedIn)) {
        const state = await window.strukt!.write<ClaudeCliState>('setup.useClaudeCli', {});
        setSaved('claude_cli');
        onSaved(`Claude: your Claude CLI login, ${planLabel(state.plan)}`);
      }
      // Spaces need their own sign-in: Continue gets it, after one approval in your browser.
      // It never holds setup: when it doesn't finish, a space's chat offers it again.
      if (conn.state && !conn.state.connected) {
        const ok = await conn.connect();
        onSaved(
          ok
            ? 'Claude: your Claude CLI login, spaces connected'
            : 'Claude: your Claude CLI login. Spaces aren’t connected yet, a space’s chat offers it',
        );
      }
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const register = continueRef.register;
  useEffect(() => {
    register(apply, 0);
  });

  const CARDS = [
    {
      id: 'api_key',
      title: 'Anthropic API key',
      text: 'Pay per token. Set spend limits in the Anthropic Console.',
    },
    {
      id: 'claude_cli',
      title: 'My Claude CLI login',
      text: 'Uses your Claude plan and its limits, through the claude command you are signed in to.',
    },
  ] as const;
  const cliDetail = !cli
    ? ''
    : !cli.installed
      ? 'Not installed. Install Claude Code, then come back.'
      : cli.unknown
        ? `Installed. Strukt couldn’t tell whether it’s signed in. ${verb} uses it anyway.`
        : !cli.loggedIn
          ? asked
            ? 'Finish signing in in Terminal, then come back.'
            : 'Not signed in.'
          : `Signed in with ${cli.method === 'claude.ai' ? planLabel(cli.plan) : 'a Console account'}.`;
  return (
    <>
      <div className={s.cards2} role="radiogroup" aria-label="How Strukt signs in to Claude">
        {CARDS.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={kind === c.id}
            disabled={busy}
            className={clsx(s.card, kind === c.id && s.cardOn)}
            onClick={() => {
              touched.current = true;
              setKind(c.id);
              setError(undefined);
            }}
          >
            <span className={s.radio} aria-hidden="true" />
            <span>
              <b>
                {c.title}
                {(
                  c.id === 'claude_cli'
                    ? saved === 'claude_cli' && (cli?.loggedIn || cli?.unknown)
                    : saved === 'api_key' && ready?.state === 'ok'
                ) ? (
                  <span className={s.tag}>In use</span>
                ) : null}
              </b>
              <small>{c.text}</small>
            </span>
          </button>
        ))}
      </div>
      {kind === 'api_key' ? (
        <>
          <div className={s.pathRow}>
            <KeyRound size={16} aria-hidden="true" />
            <Input
              className={s.grow}
              type="password"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              placeholder={
                saved === 'api_key' && ready?.state === 'ok'
                  ? 'A key is saved. Paste a new one to replace it.'
                  : 'sk-ant-…'
              }
              aria-label="Anthropic API key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </div>
          <p className={s.mut}>
            Create a key at console.anthropic.com. {verb} checks it and keeps it in your Keychain.
          </p>
        </>
      ) : (
        <>
          <Card className={r.reqs}>
            {cli === null ? (
              <p className={r.loading}>
                <Spinner /> Checking the Claude CLI…
              </p>
            ) : (
              <Req
                state={cli.loggedIn ? 'ok' : 'warn'}
                label="Claude CLI"
                detail={cliDetail}
                action={
                  !cli.loggedIn && cli.installed && window.strukt?.openTerminal ? (
                    <Button
                      size="sm"
                      icon={<Terminal size={14} />}
                      onClick={() => {
                        setAsked(true);
                        void window.strukt?.openTerminal('claude-login');
                      }}
                    >
                      Sign in…
                    </Button>
                  ) : null
                }
              />
            )}
            {cli?.loggedIn || cli?.unknown ? <ConnectClaudeRow conn={conn} /> : null}
          </Card>
          <p className={s.mut}>
            Strukt runs your own claude command and never reads its login. Spaces get a token of their own
            from your account, kept in your Keychain.
          </p>
        </>
      )}
      {/* No Claude yet, and another agent is on: offer it as the default (ADR 0034, amended). */}
      <DefaultAgentSuggestion claudeConnected={ready === null || ready.state === 'ok'} inSetup />
      {error ? (
        <p className={s.err}>{error}</p>
      ) : done ? (
        <p className={s.ok}>
          <Check size={14} aria-hidden="true" /> {done}
        </p>
      ) : ready?.state === 'ok' ? (
        <p className={s.ok}>
          <Check size={14} aria-hidden="true" /> {ready.detail}
        </p>
      ) : null}
    </>
  );
}

/**
 * How you build: Developer, or Vibe coder for people who don't write code. Choosing Vibe coder
 * turns off Code Review, Work and Activity (you can turn them back on) and asks how complex the
 * code should be.
 */
function ModeStep() {
  const mode = usePrefs((st) => st.mode);
  const setFeature = useUi((st) => st.setFeature);
  const complexity = usePrefs((st) => st.complexity);
  // The note on what turned off shows once you pick Vibe coder here, not when it was chosen before.
  const [picked, setPicked] = useState(false);
  const set = (key: string, value: string) =>
    void window.strukt?.write('settings.set', { key, value, scope: { scope: 'global' } }).catch(() => {});
  const pick = (next: ExperienceMode) => {
    if (next === mode) return;
    applyPrefs({ 'experience.mode': next });
    set('experience.mode', next);
    setPicked(true);
    if (next === 'vibe') {
      for (const id of ['reviews', 'work', 'activity'] as const) setFeature(id, false);
      applyPrefs({ 'experience.complexity': 'simple' });
      set('experience.complexity', 'simple');
    } else {
      for (const id of ['reviews', 'work', 'activity'] as const) setFeature(id, true);
    }
  };
  return (
    <>
      <div className={s.modes} role="radiogroup" aria-label="How you build">
        {EXPERIENCE_MODES.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            className={s.mode}
            onClick={() => pick(m)}
          >
            <b>{EXPERIENCE_LABEL[m]}</b>
            <small>{EXPERIENCE_HINT[m]}</small>
          </button>
        ))}
      </div>
      {mode === 'vibe' ? (
        <div className={s.complexity}>
          <b>How complex should the code be?</b>
          <Segmented
            label="Code complexity"
            value={complexity}
            onChange={(c) => {
              applyPrefs({ 'experience.complexity': c });
              set('experience.complexity', c);
            }}
            options={COMPLEXITY_LEVELS.map((c) => ({ value: c, label: COMPLEXITY_LABEL[c] }))}
          />
          <small>{COMPLEXITY_HINT[complexity]}</small>
          {picked ? (
            <small>Code Review, Work and Activity start off. Turn them on in Settings › Features.</small>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function FeaturesStep() {
  const features = useUi((st) => st.features);
  const setFeature = useUi((st) => st.setFeature);
  const mode = usePrefs((st) => st.mode);
  const connections = setupSteps(features, mode).some((x) => x.id === 'conn');
  return (
    <>
      <Card className={r.reqs}>
        {FEATURES.map((f) => (
          <div key={f.id} className={s.row}>
            <Toggle
              checked={features[f.id] ?? DEFAULT_FEATURES[f.id]}
              onChange={(on) => setFeature(f.id, on)}
              aria-label={f.label}
            />
            <span className={r.rqt}>
              <b>{f.label}</b>
              <small>{f.description}</small>
            </span>
          </div>
        ))}
      </Card>
      <p className={s.mut}>
        Spaces, the editor and Settings are always on.
        {connections ? ' Connections in the next step only ask for what your features use.' : ''}
      </p>
    </>
  );
}

function ConnectionsStep() {
  const { integrations, loadIntegrations } = useWork();
  const features = useUi((st) => st.features);
  useEffect(() => {
    void loadIntegrations();
  }, [loadIntegrations]);
  // Only what your features use: code hosts for Work and Code Review, trackers for Work.
  const wanted = (i: IntegrationView) =>
    i.tested &&
    ((i.kind === 'code_host' && (isFeatureOn(features, 'work') || isFeatureOn(features, 'reviews'))) ||
      (i.kind === 'tracker' && isFeatureOn(features, 'work')));
  const list = (integrations ?? []).filter(wanted);
  return (
    <>
      {integrations === null ? (
        <p className={r.loading}>
          <Spinner /> Loading…
        </p>
      ) : list.length ? (
        <Card className={r.reqs}>
          {list.map((i) => (
            <ConnectionRow key={i.id} integration={i} />
          ))}
        </Card>
      ) : (
        <p className={s.mut}>The features you kept use no connections.</p>
      )}
      {isFeatureOn(features, 'work') ? <TrackerLinks trackers={integrations ?? []} /> : null}
    </>
  );
}

const KIND_WORD: Record<string, string> = { code_host: 'code host', tracker: 'tracker' };
const capital = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
/** Where each service's key is made. */
const KEY_HINT: Record<string, string> = {
  linear: 'From Linear › Settings › API.',
  github: 'A token with access to your repos.',
};

/** The mock's one-line connection row: state, provider and kind, how it's signed in, Connect. */
export function ConnectionRow({ integration: i }: { integration: IntegrationView }) {
  const c = useConnect(i);
  const viaMcp = c.mcp?.ok === true;
  const connected = i.state === 'connected' || viaMcp;
  const how =
    i.method === 'cli'
      ? 'Using your GitHub CLI login'
      : i.method === 'oauth'
        ? 'Signed in'
        : 'Key in your Keychain';
  const detail = viaMcp
    ? `Through ${i.displayName}'s MCP server. ${c.mcp!.text.replace(/^Signed in through its MCP server\. /, '')}`
    : i.state === 'connected'
      ? [how, i.account].filter(Boolean).join(', ')
      : i.state === 'needs_login'
        ? 'Needs you to connect again'
        : 'Not connected';
  // The quickest way in: the GitHub CLI login, then sign-in, then the panel with a key.
  const start = () =>
    i.authMethods.includes('cli')
      ? void c.connect('cli')
      : i.authMethods.includes('oauth') && i.oauthReady
        ? void c.connect('oauth')
        : c.setConnecting(true);
  const canPaste = i.authMethods.includes('api_key');
  const cliFailed = Boolean(c.error) && i.authMethods.includes('cli');
  const mcpFailed = c.mcp !== null && !c.mcp.ok;
  return (
    <>
      <Req
        state={connected ? 'ok' : 'warn'}
        label={`${i.displayName} (${KIND_WORD[i.kind] ?? i.kind})`}
        detail={detail}
        action={
          connected ? null : c.connecting ? (
            <Button size="sm" variant="ghost" disabled={c.busy} onClick={() => c.setConnecting(false)}>
              Cancel
            </Button>
          ) : (
            <span className={s.connActs}>
              <Button size="sm" variant="primary" loading={c.busy} onClick={start}>
                {cliFailed ? 'Try again' : 'Connect'}
              </Button>
            </span>
          )
        }
      />
      {c.error && !connected && !c.connecting ? (
        <div className={s.connNote} role="alert">
          <span>{c.error}</span>
          <span className={s.connActs}>
            {cliFailed && window.strukt?.openTerminal ? (
              <Button
                size="sm"
                icon={<Terminal size={14} />}
                onClick={() => void window.strukt?.openTerminal('gh-auth-login')}
              >
                Sign in to the GitHub CLI…
              </Button>
            ) : null}
            {canPaste ? (
              <Button size="sm" variant="ghost" onClick={() => c.setConnecting(true)}>
                Paste a {c.keyName}
              </Button>
            ) : null}
          </span>
        </div>
      ) : null}
      <SignInLinkNote link={c.link} name={i.displayName} />
      {mcpFailed && !c.connecting ? (
        <div className={s.connNote} role="alert">
          <span>{c.mcp!.text}</span>
          <span className={s.connActs}>
            <Button size="sm" loading={c.busy} onClick={() => void c.connectMcp?.()}>
              Try again
            </Button>
          </span>
        </div>
      ) : null}
      {c.connecting && !connected ? (
        // The ways in, as rows like the rest of Settings: what it is on the left, the control right.
        <div className={s.connRows}>
          {canPaste ? (
            <Row
              label={`${capital(c.keyName)}`}
              hint={
                c.error ? (
                  <span className={s.errText}>{c.error}</span>
                ) : (
                  (KEY_HINT[i.id] ?? `Paste a ${i.displayName} ${c.keyName}.`)
                )
              }
            >
              <span className={s.connKeyRow}>
                <Input
                  type="password"
                  autoComplete="off"
                  autoFocus
                  placeholder={`Paste your ${c.keyName}`}
                  aria-label={`${i.displayName} ${c.keyName}`}
                  value={c.secret}
                  disabled={c.busy}
                  onChange={(e) => c.setSecret(e.target.value)}
                  onKeyDown={(e) =>
                    e.key === 'Enter' && c.secret.trim().length >= 8 && void c.connect('api_key')
                  }
                />
                <Button
                  size="sm"
                  variant="primary"
                  loading={c.busy}
                  disabled={c.secret.trim().length < 8}
                  onClick={() => void c.connect('api_key')}
                >
                  Save and connect
                </Button>
              </span>
            </Row>
          ) : null}
          {c.connectMcp ? (
            <Row
              label={`${i.displayName}'s MCP`}
              hint={
                mcpFailed ? (
                  <span className={s.errText}>{c.mcp!.text}</span>
                ) : (
                  `No key needed. You sign in to ${i.displayName} in your browser.`
                )
              }
            >
              <Button size="sm" loading={c.busy} onClick={() => void c.connectMcp!()}>
                Sign in…
              </Button>
            </Row>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

const CATEGORIES = [
  ['tracker', 'Tracker'],
  ['code_host', 'Code host'],
  ['design', 'Design'],
  ['observability', 'Observability'],
  ['cms', 'CMS'],
  ['email', 'Email'],
  ['docs', 'Docs'],
  ['database', 'Database'],
  ['messaging', 'Messaging'],
  ['other', 'Other'],
] as const;

/** Lets the wizard's Continue run what a step needs first (save the AI choice, add servers). */
export function useStepContinue() {
  const run = useRef<(() => Promise<boolean>) | null>(null);
  const [count, setCount] = useState(0);
  const register = (fn: () => Promise<boolean>, n: number) => {
    run.current = fn;
    setCount(n);
  };
  return { run, count, register };
}
type StepContinue = ReturnType<typeof useStepContinue>;

/**
 * MCP servers from other apps' configs: the exact command first. Checked ones are added when you
 * continue (or with the button, in Settings); added ones stay checked and marked.
 */
export function McpStep({
  onAdded,
  continueRef,
}: {
  onAdded?: (n: number) => void;
  continueRef?: StepContinue;
}) {
  const [scan, setScan] = useState<{ servers: FoundMcp[]; unreadable: string[] } | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [kinds, setKinds] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ added: number; failed: { name: string; reason: string }[] } | null>(
    null,
  );
  const [error, setError] = useState<string>();
  const load = () =>
    void window.strukt
      ?.query<{ servers: FoundMcp[]; unreadable: string[] }>('mcp.importScan')
      .then((sc) => {
        setScan(sc);
        setPicked((was) =>
          Object.fromEntries(
            sc.servers
              .filter((x) => !x.added && !x.problem)
              .map((x) => [`${x.source}:${x.name}`, was[`${x.source}:${x.name}`] ?? true]),
          ),
        );
        setKinds(Object.fromEntries(sc.servers.map((x) => [`${x.source}:${x.name}`, x.category])));
      })
      .catch((e: unknown) => setError(errorText(e)));
  useEffect(load, []);
  const shownError = window.strukt ? error : 'Open the Strukt app to look for MCP servers.';
  const chosen = (scan?.servers ?? []).filter(
    (x) => picked[`${x.source}:${x.name}`] && !x.added && !x.problem,
  );
  async function bring(): Promise<boolean> {
    if (!chosen.length) return true;
    setBusy(true);
    setError(undefined);
    try {
      const out = await window.strukt!.write<{
        added: unknown[];
        failed: { name: string; reason: string }[];
      }>('mcp.importFound', {
        picks: chosen.map((x) => ({
          source: x.source,
          name: x.name,
          category: kinds[`${x.source}:${x.name}`],
        })),
        confirmed: true,
      });
      setResult({ added: out.added.length, failed: out.failed });
      onAdded?.(out.added.length);
      load();
      return out.failed.length === 0;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  // The wizard's Continue adds what is checked.
  const register = continueRef?.register;
  useEffect(() => {
    register?.(bring, chosen.length);
  });
  const groups = new Map<string, FoundMcp[]>();
  for (const x of scan?.servers ?? []) groups.set(x.sourceLabel, [...(groups.get(x.sourceLabel) ?? []), x]);
  return (
    <>
      {!scan ? (
        shownError ? null : (
          <p className={r.loading}>
            <Spinner /> Looking…
          </p>
        )
      ) : !scan.servers.length ? (
        <p className={s.mut}>
          No MCP servers found in other apps. Add one any time in Settings › Connections.
        </p>
      ) : (
        <>
          <p className={s.mut}>
            Nothing runs until it is added. Added servers work in every project, and a project can turn one
            off. <b>Type</b> tells Strukt what a server is for.
          </p>
          {[...groups].map(([label, list]) => (
            <div key={label}>
              <Label className={s.lbl}>
                From {label} <span className={s.src}>{tilde(list[0]!.sourcePath)}</span>
              </Label>
              <Card className={r.reqs}>
                {list.map((x) => {
                  const k = `${x.source}:${x.name}`;
                  const disabled = x.added || !!x.problem || busy;
                  return (
                    <label key={k} className={clsx(s.row, x.added && s.rowDone)}>
                      <input
                        type="checkbox"
                        className={r.check}
                        checked={x.added || (!x.problem && !!picked[k])}
                        disabled={disabled}
                        onChange={(e) => setPicked({ ...picked, [k]: e.target.checked })}
                        aria-label={x.added ? `${x.name} is added` : `Add ${x.name}`}
                      />
                      <ServiceLogo name={x.name} hints={[commandOf(x.config)]} size={26} decorative />
                      <span className={r.rqt}>
                        <b>
                          <code>{x.name}</code>
                          {x.added ? <span className={s.tag}>Added</span> : null}
                        </b>
                        <small className={r.mono}>{x.problem ?? commandOf(x.config)}</small>
                        {x.secrets.length && !x.added ? (
                          <small>Keys {x.secrets.join(', ')} go to your Keychain</small>
                        ) : null}
                        {x.unresolved.length ? (
                          <small className={r.warn}>Set {x.unresolved.join(', ')} after adding it</small>
                        ) : null}
                      </span>
                      <Select
                        label={`Type of ${x.name}`}
                        value={kinds[k] ?? 'other'}
                        disabled={disabled}
                        onChange={(v) => setKinds({ ...kinds, [k]: v })}
                        options={CATEGORIES.map(([value, label]) => ({ value, label }))}
                      />
                    </label>
                  );
                })}
              </Card>
            </div>
          ))}
        </>
      )}
      {scan?.unreadable.length ? (
        <p className={r.warn}>Couldn&apos;t read {scan.unreadable.map(tilde).join(', ')}.</p>
      ) : null}
      {result ? (
        <p className={result.failed.length ? s.err : s.ok}>
          {result.failed.length ? null : <Check size={14} aria-hidden="true" />} {result.added} added
          {result.failed.length ? `; ${result.failed.map((f) => `${f.name}: ${f.reason}`).join('; ')}` : ''}
        </p>
      ) : null}
      {shownError ? <p className={s.err}>{shownError}</p> : null}
      {!continueRef && chosen.length ? (
        <div className={s.actions}>
          <Button variant="primary" loading={busy} onClick={() => void bring()}>
            Add {chosen.length} server{chosen.length === 1 ? '' : 's'}
          </Button>
        </div>
      ) : null}
    </>
  );
}
