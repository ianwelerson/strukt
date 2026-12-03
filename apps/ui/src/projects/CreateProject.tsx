import {
  Button,
  Card,
  Dialog,
  Input,
  Label,
  Segmented,
  Select,
  Spinner,
  Toggle,
  Wizard,
  WizardFooter,
} from '@strukt/ui-kit';
import { Check, Search, Sparkles, Terminal, X } from 'lucide-react';
import { clsx } from 'clsx';
import { useEffect, useState, type ReactNode } from 'react';
import { useWorkspace, type RepoInspection } from '../data/workspace';
import { useUi } from '../store';
import { JobLog } from './RepoPicker';
import { errorText, tilde, useJob, type JobView } from './jobs';
import styles from './Projects.module.css';
import { useProjectFolders, WhereField } from './WhereField';

export const CREATE_STEPS = [
  { id: 'starter', label: 'Starter' },
  { id: 'questions', label: 'Questions' },
  { id: 'create', label: 'Create' },
  { id: 'commands', label: 'Commands' },
  { id: 'host', label: 'Code host' },
  { id: 'settings', label: 'Repo settings' },
] as const;
type StepId = (typeof CREATE_STEPS)[number]['id'];

type HostMode = 'new' | 'empty' | 'skip';
/** What you chose on Connect it to the code host. Kept in the wizard, so Back and Continue keep it. */
interface HostChoice {
  mode: HostMode;
  owner: string;
  repoName: string;
  isPrivate: boolean;
  description: string;
  existing: string;
}
type Owner = { login: string; kind: 'user' | 'org' };

/** The steps that apply: Repo settings needs a repo on the code host, so Not now leaves it out. */
export const createSteps = (mode: HostMode) =>
  CREATE_STEPS.filter((s) => s.id !== 'settings' || mode !== 'skip');

/** The repo Continue pushes to, and whether the fields are filled in enough to try. */
const hostTarget = (h: HostChoice) => {
  const target = h.mode === 'new' ? `${h.owner}/${h.repoName}` : h.existing.trim();
  const ready =
    h.mode === 'skip' ||
    (h.mode === 'new' ? Boolean(h.owner && /^[A-Za-z0-9._-]{1,100}$/.test(h.repoName)) : target.length > 2);
  return { target, ready };
};

type Answer = string | boolean;
interface Question {
  id: string;
  label: string;
  help?: string;
  kind: 'toggle' | 'choice';
  choices?: { value: string; label: string }[];
  default: Answer;
}
interface Starter {
  id: string;
  name: string;
  description: string;
  package: string;
  questions: Question[];
  packageManager: boolean;
}
type RepoChange = { kind: string } & Record<string, unknown>;
interface Proposal {
  id: string;
  title: string;
  why: string;
  change: RepoChange;
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const PMS = ['npm', 'pnpm', 'yarn', 'bun'] as const;
type Pm = (typeof PMS)[number];
/** Without the engine (the browser preview) every call is refused, and the wizard says so. */
const NO_ENGINE = 'Creating a project needs the Strukt app.';
const q = <T,>(path: string, input?: unknown) =>
  window.strukt ? window.strukt.query<T>(path as never, input) : Promise.reject(new Error(NO_ENGINE));
const w = <T,>(path: string, input: unknown) =>
  window.strukt ? window.strukt.write<T>(path as never, input) : Promise.reject(new Error(NO_ENGINE));

/** Create a new project: a starter with your answers, then the code host and the repo's settings. */
export function CreateProject() {
  const open = useUi((s) => s.dialog?.kind === 'createProject');
  return open ? <CreateWizard /> : null;
}

function CreateWizard() {
  const close = () => useUi.getState().openDialog(null);
  const [step, setStep] = useState<StepId>('starter');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Starter
  const [query, setQuery] = useState('');
  const [starters, setStarters] = useState<Starter[]>([]);
  const [starter, setStarter] = useState<Starter | null>(null);
  /** A starter Strukt doesn't know, by its npm create name. */
  const [custom, setCustom] = useState<string | null>(null);
  const [name, setName] = useState('');
  /** Where the starter runs, when not your code folder. */
  const [where, setWhere] = useState('');
  const folders = useProjectFolders();
  const target = where || folders?.[0] || '';
  /** Sent only when it isn't the code folder: the engine uses that by default. */
  const folderInput = where && where !== folders?.[0] ? { folder: where } : {};
  const inWhere = target ? tilde(target) : 'your code folder';
  // Questions
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [pm, setPm] = useState<Pm>('npm');
  const [command, setCommand] = useState('');
  // Create
  const [started, setStarted] = useState<JobView | null>(null);
  const [found, setFound] = useState<RepoInspection | null>(null);
  const { job, error: followError } = useJob(started, (j) => setFound(j.inspection));
  // Commands
  const [commands, setCommands] = useState<Record<string, { setup?: string; run?: string; checks?: string }>>(
    {},
  );
  const [projectId, setProjectId] = useState<string | null>(null);
  // Code host
  const [host, setHost] = useState<HostChoice>({
    mode: 'new',
    owner: '',
    repoName: '',
    isPrivate: true,
    description: '',
    existing: '',
  });
  const [owners, setOwners] = useState<Owner[] | null>(null);
  /** The code host's own name, from the owners it lists. GitHub, the usual one, until it answers. */
  const [hostName, setHostName] = useState('GitHub');
  const [hostError, setHostError] = useState<string | null>(null);
  const [pushed, setPushed] = useState<string | null>(null);
  /** Continue on Connect it to the code host asks first: it creates a repo or pushes to one. */
  const [confirming, setConfirming] = useState(false);
  const project = useWorkspace((s) => s.projects.find((p) => p.id === projectId));
  const steps = createSteps(host.mode);

  // The owners load when the step opens: they ask the code host.
  const onHost = step === 'host';
  useEffect(() => {
    if (!onHost || owners) return;
    let live = true;
    void q<{ owners: Owner[]; hostName?: string }>('projects.repoOwners')
      .then((o) => {
        if (!live) return;
        setOwners(o.owners);
        if (o.hostName) setHostName(o.hostName);
        setHost((h) => ({ ...h, owner: h.owner || (o.owners[0]?.login ?? '') }));
      })
      .catch((e) => live && (setOwners([]), setHostError(errorText(e))));
    return () => {
      live = false;
    };
  }, [onHost, owners]);

  useEffect(() => {
    let live = true;
    void q<Starter[]>('projects.starters', { query })
      .then((list) => live && setStarters(list))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [query]);

  const chosen = custom ?? starter?.id ?? null;
  const choice = chosen && NAME.test(name) ? { starter: chosen, name, answers, packageManager: pm } : null;
  const choiceKey = JSON.stringify(choice);
  useEffect(() => {
    if (!choice) return;
    let live = true;
    void q<{ command: string }>('projects.starterCommand', choice)
      .then((c) => live && setCommand(c.command))
      .catch((e) => live && setCommand(errorText(e)));
    return () => {
      live = false;
    };
    // The choice's content decides the command.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choiceKey]);

  const pickStarter = (s: Starter) => {
    setStarter(s);
    setCustom(null);
    setAnswers(Object.fromEntries(s.questions.map((x) => [x.id, x.default])));
  };
  const typed = query.trim().toLowerCase();
  const offerCustom =
    typed.length > 1 &&
    /^(@?[a-z0-9-~][a-z0-9-._~]*)(\/[a-z0-9-~][a-z0-9-._~]*)?$/.test(typed) &&
    !starters.some((s) => s.id === typed);

  async function run() {
    if (!choice) return;
    setError(null);
    setBusy(true);
    setFound(null);
    try {
      setStarted(await w<JobView>('projects.createFromStarter', { ...choice, ...folderInput }));
      setStep('create');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function adopt() {
    setError(null);
    setBusy(true);
    try {
      setFound(await w<RepoInspection>('projects.adoptFolder', { name, ...folderInput }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function addProject() {
    if (!found) return;
    setError(null);
    setBusy(true);
    try {
      const picks = found.detection.projects
        .filter((p) => !found.added.includes(p.appPath))
        .map((p) => ({
          appPath: p.appPath,
          name: p.appPath === '.' ? name : p.name,
          commands: { ...p.commands, ...(commands[p.appPath] ?? {}) },
        }));
      const added = await useWorkspace.getState().addProjects(found.root, picks);
      setProjectId(added[0]?.id ?? null);
      setHost((h) => ({ ...h, repoName: h.repoName || name }));
      setStep('host');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  /** Creates the repo (or checks the empty one), then pushes. Continue on Connect it to the code host. */
  async function publish() {
    if (!projectId) return;
    const { target } = hostTarget(host);
    setHostError(null);
    setBusy(true);
    try {
      const out = await w<{ repo: string }>('projects.publish', {
        projectId,
        repo: target,
        ...(host.mode === 'new'
          ? {
              create: {
                private: host.isPrivate,
                ...(host.description.trim() ? { description: host.description.trim() } : {}),
              },
            }
          : {}),
      });
      setPushed(out.repo);
      await useWorkspace.getState().load();
      setStep('settings');
    } catch (e) {
      setHostError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const index = steps.findIndex((s) => s.id === step);
  const last = index === steps.length - 1;
  const linked = Boolean(pushed || project?.remoteUrl);
  const running = job?.state === 'running';
  /** The starter stopped and Terminal finishes it: Continue then takes the folder. */
  const inTerminal = step === 'create' && Boolean(job) && !running && !found;
  const canContinue =
    step === 'starter'
      ? Boolean(chosen) && NAME.test(name)
      : step === 'questions'
        ? Boolean(choice)
        : step === 'create'
          ? Boolean(found) || inTerminal
          : step === 'commands'
            ? Boolean(found)
            : step === 'host'
              ? Boolean(projectId) && (linked || hostTarget(host).ready)
              : true;
  const next = () => {
    setError(null);
    if (step === 'questions') return void run();
    if (inTerminal) return void adopt();
    if (step === 'commands') return projectId ? setStep('host') : void addProject();
    if (step === 'host' && !linked && host.mode !== 'skip') return setConfirming(true);
    if (last) return close();
    setStep(steps[index + 1]!.id);
  };
  const nextLabel =
    step === 'questions'
      ? 'Create'
      : step === 'commands' && !projectId
        ? 'Add project'
        : step === 'host' && !linked && host.mode === 'new'
          ? 'Create repo and push…'
          : step === 'host' && !linked && host.mode === 'empty'
            ? 'Push to repo…'
            : last
              ? 'Done'
              : 'Continue';
  /** Back keeps what you entered. Once the starter ran, its own steps stay behind it. */
  const back =
    step === 'starter' || (step === 'create' && found)
      ? undefined
      : () => {
          setError(null);
          if (step === 'create') {
            // The starter stopped: change the answers and run it again.
            setStarted(null);
            return setStep('questions');
          }
          setStep(steps[index - 1]!.id);
        };
  const label = custom ? `npm create ${custom}` : (starter?.name ?? 'The starter');

  const HEADINGS: Record<StepId, [string, ReactNode]> = {
    starter: [
      'Pick a starter',
      'Strukt runs it with your answers in the folder you choose, then sets the new folder up as a project.',
    ],
    questions: [
      starter && !custom ? `${starter.name} asks` : 'Questions',
      custom
        ? 'Strukt doesn’t know this starter’s questions. It runs with its defaults, and anything it still asks you finish in Terminal.'
        : 'The starter’s questions, as fields. Strukt passes your answers as flags, so nothing waits in a terminal.',
    ],
    create: [
      job?.state === 'running' ? `Creating ${name}` : found ? `${name} is ready` : 'Finish in Terminal',
      job?.state === 'running' || found
        ? 'The starter’s output, as it runs. Then a git repo and a first commit, if the starter didn’t make them.'
        : 'The starter couldn’t finish here. Nothing else changed.',
    ],
    commands: [
      'Commands',
      'Read from package.json. Setup installs dependencies, Run starts the app, Checks run before a push.',
    ],
    host: [
      `Connect it to ${hostName}`,
      'Push the first commit so spaces can open pull requests. You can skip this.',
    ],
    settings: [
      'Repo settings',
      `Optional. The AI asks a few questions and proposes the repo’s settings. Nothing changes on ${hostName} until you apply a change.`,
    ],
  };
  const [headTitle, headText] = HEADINGS[step];
  const branch = project?.defaultBranch ?? 'main';
  const ask = publishQuestion(host, branch, hostName);

  return (
    <Wizard
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title="Create a new project"
      icon={<Sparkles size={16} />}
      steps={steps}
      step={step}
      onStep={(s) => {
        // Once the starter ran, its own steps are done.
        if (started && (s === 'starter' || s === 'questions')) return;
        setStep(s);
      }}
      busy={busy || running}
      note={
        steps.some((s) => s.id === 'settings')
          ? `Repo settings are optional. Skip them and set them later on ${hostName}.`
          : 'The project stays on this Mac. Push it later, and it picks up its remote.'
      }
      heading={
        <>
          <h3>{headTitle}</h3>
          <p>{headText}</p>
        </>
      }
      footer={
        <WizardFooter
          {...(back ? { onBack: back } : {})}
          backDisabled={busy || running}
          next={{ label: nextLabel, onClick: next, disabled: !canContinue || running, loading: busy }}
        />
      }
    >
      {step === 'starter' ? (
        <>
          <div className={styles.search}>
            <Search size={15} aria-hidden="true" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search starters, or type any npm create name"
              aria-label="Search starters"
            />
          </div>
          <div className={styles.starters} role="radiogroup" aria-label="Starters">
            {starters.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={!custom && starter?.id === s.id}
                className={clsx(styles.starter, !custom && starter?.id === s.id && styles.starterOn)}
                onClick={() => pickStarter(s)}
              >
                <b>{s.name}</b>
                <small>{s.description}</small>
                <code>{s.package}</code>
              </button>
            ))}
            {offerCustom ? (
              <button
                type="button"
                role="radio"
                aria-checked={custom === typed}
                className={clsx(styles.starter, custom === typed && styles.starterOn)}
                onClick={() => {
                  setCustom(typed);
                  setStarter(null);
                  setAnswers({});
                }}
              >
                <b>npm create {typed}</b>
                <small>A starter Strukt doesn’t know. What it still asks, you answer in Terminal.</small>
              </button>
            ) : null}
          </div>
          {window.strukt ? null : <p className={styles.mut}>{NO_ENGINE}</p>}
          <Label>Name</Label>
          <Input
            className={styles.mono}
            value={name}
            onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, '-'))}
            placeholder="my-app"
            aria-label="Name"
          />
          <p className={styles.mut}>
            {name ? `Made in ${inWhere} as ${name}.` : 'Lowercase letters, digits, dots and dashes.'}
          </p>
          {folders ? <WhereField value={where} onChange={setWhere} folders={folders} /> : null}
        </>
      ) : null}

      {step === 'questions' ? (
        <>
          {starter && !custom ? (
            <Card className={styles.list}>
              {starter.questions.map((x) => (
                <div key={x.id} className={styles.row}>
                  <span className={styles.nm}>
                    <b>{x.label}</b>
                    {x.help ? <small>{x.help}</small> : null}
                  </span>
                  {x.kind === 'toggle' ? (
                    <Toggle
                      checked={answers[x.id] === true}
                      onChange={(on) => setAnswers((a) => ({ ...a, [x.id]: on }))}
                      aria-label={x.label}
                    />
                  ) : (
                    <Select
                      label={x.label}
                      value={String(answers[x.id] ?? x.default)}
                      onChange={(v) => setAnswers((a) => ({ ...a, [x.id]: v }))}
                      options={(x.choices ?? []).map((c) => ({ value: c.value, label: c.label }))}
                    />
                  )}
                </div>
              ))}
              {starter.packageManager ? (
                <div className={styles.row}>
                  <span className={styles.nm}>
                    <b>Package manager</b>
                  </span>
                  <Segmented
                    label="Package manager"
                    value={pm}
                    onChange={setPm}
                    options={PMS.map((p) => ({ value: p, label: p }))}
                  />
                </div>
              ) : null}
            </Card>
          ) : null}
          <Label>Strukt runs</Label>
          <code className={styles.cmd}>{(choice && command) || '…'}</code>
          <p className={styles.mut}>It runs code from npm on this Mac, in {inWhere}.</p>
        </>
      ) : null}

      {step === 'create' ? (
        <>
          {job ? (
            <Card className={styles.jobCard}>
              <div className={styles.jobHead}>
                {job.state === 'running' ? <Spinner /> : null}
                <span className={styles.nm}>
                  <b>{label}</b>
                  <small>
                    {job.state === 'running' ? `Running in ${inWhere}` : (job.error ?? 'Finished')}
                  </small>
                </span>
                {job.state === 'running' ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<X size={14} />}
                    onClick={() => void w('projects.stopJob', { jobId: job.id })}
                  >
                    Stop
                  </Button>
                ) : null}
              </div>
              <JobLog job={job} lines={14} />
            </Card>
          ) : null}
          {found ? (
            <p className={styles.ok}>
              <Check size={14} /> Created at {tilde(found.root)}, a git repo on {found.defaultBranch}
            </p>
          ) : job && job.state !== 'running' ? (
            <>
              {job.manual ? (
                <code className={styles.cmd}>
                  cd {tilde(job.manual.cwd)} && {job.manual.command}
                </code>
              ) : null}
              <div className={styles.actions}>
                <Button
                  variant="primary"
                  icon={<Terminal size={14} />}
                  onClick={() =>
                    void window.strukt!.openJobTerminal(job.id).catch((e) => setError(errorText(e)))
                  }
                >
                  Finish in Terminal
                </Button>
              </div>
              <p className={styles.mut}>
                Terminal runs the same command. When it’s done, Continue sets up the folder. Back changes the
                answers.
              </p>
            </>
          ) : null}
        </>
      ) : null}

      {step === 'commands' && found ? (
        <div className={styles.cmds}>
          <div className={styles.cmdHead} aria-hidden="true">
            <span>Project</span>
            <span>Setup</span>
            <span>Run</span>
            <span>Checks</span>
          </div>
          {found.detection.projects
            .filter((p) => !found.added.includes(p.appPath))
            .map((p) => {
              const c = { ...p.commands, ...(commands[p.appPath] ?? {}) };
              const title = p.appPath === '.' ? name : p.name;
              return (
                <div key={p.appPath} className={styles.cmdRow}>
                  <b>{title}</b>
                  {(['setup', 'run', 'checks'] as const).map((k) => (
                    <Input
                      key={k}
                      className={styles.mono}
                      value={c[k] ?? ''}
                      disabled={Boolean(projectId)}
                      aria-label={`${k} command for ${title}`}
                      onChange={(e) =>
                        setCommands((all) => ({ ...all, [p.appPath]: { ...c, [k]: e.target.value } }))
                      }
                    />
                  ))}
                </div>
              );
            })}
        </div>
      ) : null}

      {step === 'host' ? (
        <HostStep
          projectId={projectId}
          choice={host}
          onChoice={(patch) => {
            setHostError(null);
            setHost((h) => ({ ...h, ...patch }));
          }}
          owners={owners}
          branch={branch}
          linked={pushed ?? project?.remoteUrl ?? null}
          publishing={busy}
          error={hostError}
          hostName={hostName}
        />
      ) : null}
      {step === 'settings' ? (
        <>
          {pushed ? (
            <p className={styles.ok}>
              <Check size={14} /> Pushed {project?.defaultBranch ?? 'main'} to {pushed}
            </p>
          ) : null}
          <SettingsStep projectId={projectId} />
        </>
      ) : null}

      {error || followError ? (
        <p className={styles.error} role="alert">
          {error ?? followError}
        </p>
      ) : null}
      <Dialog
        open={confirming}
        onOpenChange={(o) => (o ? undefined : setConfirming(false))}
        title={ask.title}
        description={ask.text}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setConfirming(false);
                void publish();
              }}
            >
              {ask.action}
            </Button>
          </>
        }
      />
    </Wizard>
  );
}

/** What Continue asks before it creates a repo on the code host or pushes to one. */
function publishQuestion(
  h: HostChoice,
  branch: string,
  hostName: string,
): { title: string; text: string; action: string } {
  const { target } = hostTarget(h);
  return h.mode === 'new'
    ? {
        title: `Create ${target} on ${hostName}, ${h.isPrivate ? 'private' : 'public'}, and push ${branch}?`,
        text: h.isPrivate
          ? 'Only you and the people you add can see it.'
          : 'Anyone on the internet can see its code.',
        action: 'Create repo and push',
      }
    : {
        title: `Push ${branch} to ${target}?`,
        text: 'Strukt checks it has no commits first, so nothing there is replaced.',
        action: 'Push to repo',
      };
}

/**
 * Connect it to the code host: create a repo, use an empty one, or not now. The wizard's Continue
 * does what you chose and says so on its label, so the step has no buttons of its own.
 */
function HostStep({
  projectId,
  choice,
  onChoice,
  owners,
  branch,
  linked,
  publishing,
  error,
  hostName,
}: {
  projectId: string | null;
  choice: HostChoice;
  onChoice: (patch: Partial<HostChoice>) => void;
  owners: Owner[] | null;
  branch: string;
  linked: string | null;
  publishing: boolean;
  error: string | null;
  hostName: string;
}) {
  if (!projectId) return <p className={styles.mut}>Add the project first.</p>;
  if (linked)
    return (
      <p className={styles.ok}>
        <Check size={14} /> Pushed {branch} to {linked}
      </p>
    );
  const { mode } = choice;
  const { target } = hostTarget(choice);
  return (
    <>
      <div className={styles.saveCards} role="radiogroup" aria-label={`Connect it to ${hostName}`}>
        {(
          [
            ['new', 'Create a repo', `Strukt creates it on ${hostName}, empty, then pushes.`],
            ['empty', 'Use an existing empty repo', 'Strukt checks it has no commits first.'],
            ['skip', 'Not now', 'The project stays on this Mac.'],
          ] as const
        ).map(([id, title, text]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={mode === id}
            disabled={publishing}
            className={clsx(styles.saveCard, mode === id && styles.saveOn)}
            onClick={() => onChoice({ mode: id })}
          >
            <span className={styles.radio} aria-hidden="true" />
            <span>
              <b>{title}</b>
              <small>{text}</small>
            </span>
          </button>
        ))}
      </div>
      {mode === 'new' ? (
        <div className={styles.form}>
          <span>Owner</span>
          {owners?.length ? (
            <Select
              label="Owner"
              value={choice.owner}
              onChange={(owner) => onChoice({ owner })}
              options={owners.map((o) => ({
                value: o.login,
                label: o.login,
                description: o.kind === 'org' ? 'Organization' : 'You',
              }))}
            />
          ) : (
            <Input
              value={choice.owner}
              disabled={publishing}
              onChange={(e) => onChoice({ owner: e.target.value.trim() })}
              aria-label="Owner"
            />
          )}
          <span>Name</span>
          <Input
            className={styles.mono}
            value={choice.repoName}
            disabled={publishing}
            onChange={(e) => onChoice({ repoName: e.target.value })}
            aria-label="Repo name"
          />
          <span>Visibility</span>
          <Segmented
            label="Visibility"
            value={choice.isPrivate ? 'private' : 'public'}
            onChange={(v) => onChoice({ isPrivate: v === 'private' })}
            options={[
              { value: 'private', label: 'Private' },
              { value: 'public', label: 'Public' },
            ]}
          />
          <span>Description</span>
          <Input
            value={choice.description}
            disabled={publishing}
            onChange={(e) => onChoice({ description: e.target.value })}
            aria-label="Description"
          />
        </div>
      ) : mode === 'empty' ? (
        <Input
          className={styles.mono}
          value={choice.existing}
          disabled={publishing}
          onChange={(e) => onChoice({ existing: e.target.value })}
          placeholder="owner/name or its link"
          aria-label="Empty repo"
        />
      ) : null}
      {publishing ? (
        <p className={styles.progress} role="status">
          <Spinner />
          {mode === 'new'
            ? `Creating ${target} on ${hostName} and pushing ${branch}`
            : `Pushing ${branch} to ${target}`}
        </p>
      ) : mode === 'skip' ? (
        <p className={styles.mut}>Push it later from a terminal, then the project picks up its remote.</p>
      ) : (
        <p className={styles.mut}>
          {mode === 'new'
            ? `Continue creates ${target} on ${hostName}, ${choice.isPrivate ? 'private' : 'public'}, then pushes ${branch}.`
            : `Continue checks ${target || 'the repo'} has no commits, then pushes ${branch}.`}
        </p>
      )}
      {error ? (
        <p className={styles.error} role="alert">
          {error} Continue tries again.
        </p>
      ) : null}
    </>
  );
}

/** Repo settings: a few answers, the AI's proposal, and each change applied after you confirm it. */
function SettingsStep({ projectId }: { projectId: string | null }) {
  const project = useWorkspace((s) => s.projects.find((p) => p.id === projectId));
  const [team, setTeam] = useState<'solo' | 'team'>('solo');
  const [flow, setFlow] = useState<'pr' | 'direct'>('pr');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [people, setPeople] = useState('');
  const [proposal, setProposal] = useState<{ proposals: Proposal[]; note: string | null } | null>(null);
  const [applied, setApplied] = useState<Record<string, 'applied' | 'skipped'>>({});
  const [asking, setAsking] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!projectId || !project?.remoteUrl)
    return <p className={styles.mut}>Push the project to GitHub first. Then the AI can set up its repo.</p>;

  async function propose() {
    setBusy(true);
    setError(null);
    try {
      setProposal(
        await w('projects.proposeRepoSettings', {
          projectId,
          answers: {
            team,
            flow,
            visibility,
            people: people
              .split(/[\s,]+/)
              .map((p) => p.replace(/^@/, ''))
              .filter(Boolean),
          },
        }),
      );
      setApplied({});
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function apply(p: Proposal) {
    setBusy(true);
    setError(null);
    try {
      await w('projects.applyRepoChange', { projectId, change: p.change });
      setApplied((a) => ({ ...a, [p.id]: 'applied' }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }

  return (
    <>
      <Card className={styles.list}>
        <div className={styles.row}>
          <span className={styles.nm}>
            <b>Who works on it?</b>
          </span>
          <Segmented
            label="Who works on it?"
            value={team}
            onChange={setTeam}
            options={[
              { value: 'solo', label: 'Just me' },
              { value: 'team', label: 'A team' },
            ]}
          />
        </div>
        <div className={styles.row}>
          <span className={styles.nm}>
            <b>How do changes land?</b>
          </span>
          <Segmented
            label="How do changes land?"
            value={flow}
            onChange={setFlow}
            options={[
              { value: 'pr', label: 'Pull requests' },
              { value: 'direct', label: 'Straight to the branch' },
            ]}
          />
        </div>
        <div className={styles.row}>
          <span className={styles.nm}>
            <b>Who can see it?</b>
          </span>
          <Segmented
            label="Who can see it?"
            value={visibility}
            onChange={setVisibility}
            options={[
              { value: 'private', label: 'Private' },
              { value: 'public', label: 'Public' },
            ]}
          />
        </div>
        <div className={styles.row}>
          <span className={styles.nm}>
            <b>People to add</b>
            <small>GitHub usernames, comma separated</small>
          </span>
          <Input
            className={styles.name}
            value={people}
            onChange={(e) => setPeople(e.target.value)}
            aria-label="People to add"
          />
        </div>
      </Card>
      <div className={styles.actions}>
        <Button icon={<Sparkles size={14} />} loading={busy && !asking} onClick={() => void propose()}>
          {proposal ? 'Propose again' : 'Propose settings'}
        </Button>
      </div>
      {proposal ? (
        <>
          {proposal.note ? <p className={styles.mut}>{proposal.note}</p> : null}
          <Card className={styles.list} aria-label="Proposed settings">
            {proposal.proposals.map((p) => (
              <div key={p.id} className={styles.row}>
                <span className={styles.nm}>
                  <b>{p.title}</b>
                  <small>{p.why}</small>
                </span>
                {applied[p.id] === 'applied' ? (
                  <span className={styles.ok}>
                    <Check size={14} /> Applied
                  </span>
                ) : applied[p.id] === 'skipped' ? (
                  <span className={styles.mut}>Skipped</span>
                ) : (
                  <>
                    <Button size="sm" onClick={() => setAsking(p)}>
                      Apply…
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setApplied((a) => ({ ...a, [p.id]: 'skipped' }))}
                    >
                      Skip
                    </Button>
                  </>
                )}
              </div>
            ))}
          </Card>
        </>
      ) : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <Dialog
        open={asking !== null}
        onOpenChange={(o) => (o ? undefined : setAsking(null))}
        title="Change this on GitHub?"
        description={
          asking ? `${asking.title}. ${asking.why} You can undo it in the repo’s settings on GitHub.` : ''
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsking(null)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => asking && void apply(asking)}>
              Apply
            </Button>
          </>
        }
      />
    </>
  );
}
