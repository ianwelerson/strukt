import { Card, Input, Label, Toggle, Wizard, WizardFooter } from '@strukt/ui-kit';
import { FolderGit2 } from 'lucide-react';
import { clsx } from 'clsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { type ProjectPick, type RepoInspection, useWorkspace } from '../data/workspace';
import { ProjectAvatar } from '../shell/Avatar';
import { RepoPicker, type CodeRepos, type RepoAction } from './RepoPicker';
import { tilde } from './jobs';
import { useUi } from '../store';
import styles from './Projects.module.css';

const STEPS = [
  { id: 'repo', label: 'Repository' },
  { id: 'projects', label: 'Projects' },
  { id: 'commands', label: 'Commands' },
  { id: 'envs', label: 'Environments' },
  { id: 'review', label: 'Review' },
] as const;
type StepId = (typeof STEPS)[number]['id'];

interface Row extends ProjectPick {
  keep: boolean;
  added: boolean;
  wholeRepo: boolean;
  icon: RepoInspection['detection']['projects'][number]['icon'];
  commands: { setup?: string; run?: string; checks?: string };
  /** An app of a monorepo whose setup is the whole repo's (left empty here). */
  inheritsSetup: boolean;
  /** Its name and commands came from the repo's `.strukt/`. */
  fromRepo: boolean;
  /** Detection left it out (no dev script): why, shown until you check it. */
  leftOut?: string;
}

/** Detection marks an app that installs from the whole repo as "(from <repo>)". */
const INHERITS = /^\(from .*\)$/;

/** The rows, with what the engine will use for each (`proposed`): the window adds nothing of its own. */
const rowsFrom = (found: RepoInspection): Row[] =>
  [
    ...found.detection.projects.map((p) => ({ ...p, reason: undefined })),
    ...(found.detection.leftOut ?? []),
  ].map((p) => {
    const added = found.added.includes(p.appPath);
    const proposed = found.proposed?.[p.appPath];
    const saved = found.saved?.[p.appPath];
    const commands = { ...(proposed?.commands ?? { ...p.commands, ...(saved?.commands ?? {}) }) };
    const inheritsSetup = !p.wholeRepo && (!commands.setup || INHERITS.test(commands.setup));
    if (inheritsSetup) commands.setup = '';
    return {
      appPath: p.appPath,
      name: proposed?.name ?? saved?.name ?? p.name,
      keep: !added && !p.reason,
      added,
      wholeRepo: p.wholeRepo,
      icon: p.icon,
      commands,
      inheritsSetup,
      fromRepo: proposed?.fromRepo ?? Boolean(saved),
      ...(p.reason ? { leftOut: p.reason } : {}),
    };
  });

/** "staging" → "Staging"; branches with a slash keep their name. */
const envName = (branch: string) =>
  branch.includes('/') ? branch : branch.charAt(0).toUpperCase() + branch.slice(1);

const where = (r: Pick<Row, 'appPath'>) => (r.appPath === '.' ? 'whole repo' : r.appPath);
const iconText = (r: Row) =>
  r.icon.kind === 'file'
    ? `icon ${r.icon.path}${r.icon.badge ? `, badge ${r.icon.badge}` : ''}`
    : `no favicon, letter ${r.icon.letter}`;
const avatarOf = (r: Row) =>
  r.icon.kind === 'letter'
    ? { letter: r.icon.letter, color: r.icon.color }
    : { letter: r.icon.badge ?? r.name.slice(0, 1).toUpperCase(), color: 'var(--raised-2)' };

/** Add a project: pick a repo, keep the apps you want, confirm their commands, review. */
export function AddProject() {
  const open = useUi((s) => s.dialog?.kind === 'addProject');
  // Mounted only while open, so every visit starts fresh.
  return open ? <AddProjectWizard /> : null;
}

/** The environments saved in the repo for any of its projects, by branch (the engine's `proposed`). */
const savedEnvs = (found: RepoInspection) => {
  const out = new Map<string, string>();
  const lists = found.proposed
    ? Object.values(found.proposed).map((p) => p.environments)
    : Object.values(found.saved ?? {}).map((p) => p.environments ?? []);
  for (const list of lists) for (const e of list) if (!out.has(e.baseBranch)) out.set(e.baseBranch, e.name);
  return out;
};

/** Long-lived branches, then branches the repo saved as environments that the guess missed. */
const envChoices = (found: RepoInspection) => {
  const saved = savedEnvs(found);
  const long = found.longLivedBranches.map((b) => ({
    branch: b.branch,
    name: saved.get(b.branch) ?? envName(b.branch),
    found: b.remote ? 'on origin' : 'in this repo',
  }));
  const more = [...saved]
    .filter(([branch]) => !long.some((b) => b.branch === branch))
    .map(([branch, name]) => ({ branch, name, found: 'in the repo’s .strukt/' }));
  return [...long, ...more];
};

/** Environments saved in the repo win over the guess. Release branches come and go, so they start off. */
const envsFrom = (found: RepoInspection) => {
  const saved = savedEnvs(found);
  return Object.fromEntries(
    envChoices(found).map((b) => [
      b.branch,
      saved.size ? saved.has(b.branch) : !b.branch.startsWith('release'),
    ]),
  );
};

function AddProjectWizard() {
  const fromSetup = useUi((s) => s.dialog?.kind === 'addProject' && s.dialog.fromSetup === true);
  // From setup, Cancel goes back to setup's First project step, and adding goes on to Done.
  const close = () => useUi.getState().openDialog(fromSetup ? { kind: 'setup', step: 'first' } : null);
  const [saveTo, setSaveTo] = useState<'local' | 'repo'>('local');
  const { addProjects, engine } = useWorkspace();
  // Setup's First project step opens this with a repo from your code folder already read.
  const initial = useUi((s) => (s.dialog?.kind === 'addProject' ? (s.dialog.found ?? null) : null));
  const [step, setStep] = useState<StepId>(initial ? 'projects' : 'repo');
  const [found, setFound] = useState<RepoInspection | null>(initial);
  const [rows, setRows] = useState<Row[]>(initial ? rowsFrom(initial) : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** Long-lived branches to add as environments, by branch. */
  const [envs, setEnvs] = useState<Record<string, boolean>>(initial ? envsFrom(initial) : {});
  /** You changed an environment: then your list goes to every project instead of the repo's. */
  const [envsTouched, setEnvsTouched] = useState(false);
  /** The repos in your code folder (undefined while they load, null with no code folder). */
  const lists = !initial && Boolean(window.strukt?.codeRepos);
  const [code, setCode] = useState<CodeRepos | null | undefined>(lists ? undefined : null);
  /** The engine can clone from your code host (not in the browser preview). */
  const canClone = !initial && Boolean(window.strukt) && engine !== 'browser';
  useEffect(() => {
    if (!lists) return;
    let live = true;
    window
      .strukt!.codeRepos()
      .then((c) => live && setCode(c))
      .catch(() => live && setCode(null));
    return () => {
      live = false;
    };
  }, [lists]);

  const kept = rows.filter((r) => r.keep && !r.added);
  const update = (appPath: string, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.appPath === appPath ? { ...r, ...patch } : r)));

  /** The clone Continue starts on Which repository?, while the pick isn't on this Mac. */
  const [repoAction, setRepoAction] = useState<RepoAction | null>(null);
  /** Continue started a clone: when it's read, the wizard moves on by itself. */
  const advance = useRef(false);

  const take = (result: RepoInspection | null) => {
    // A new pick clears it, so only the clone you started moves the wizard on.
    if (!result || advance.current) {
      const go = Boolean(result) && advance.current;
      advance.current = false;
      if (go && rowsFrom(result!).some((r) => !r.added)) setStep('projects');
    }
    setError(undefined);
    setFound(result);
    setRows(result ? rowsFrom(result) : []);
    setEnvs(result ? envsFrom(result) : {});
    setEnvsTouched(false);
  };

  async function create() {
    if (!found) return;
    setError(undefined);
    setBusy(true);
    try {
      const whole = rows.find((r) => r.wholeRepo);
      const wholeKept = Boolean(whole && (whole.added || whole.keep));
      const added = await addProjects(
        found.root,
        kept.map((r) => ({
          appPath: r.appPath,
          name: r.name.trim(),
          commands: {
            ...r.commands,
            // Empty: install from the whole repo, or, when it isn't a project, its own command.
            setup:
              r.inheritsSetup && !r.commands.setup?.trim()
                ? wholeKept
                  ? `(from ${found.name})`
                  : (whole?.commands.setup ?? '')
                : r.commands.setup,
          },
        })),
        // Left as the repo saved them, the engine gives each project its own, as the CLI does.
        !envsTouched && found.proposed && savedEnvs(found).size
          ? undefined
          : envChoices(found)
              .filter((b) => envs[b.branch])
              .map((b) => ({ name: b.name, baseBranch: b.branch })),
        { saveInRepo: saveTo === 'repo' },
      );
      if (saveTo === 'repo' && added[0]) {
        // A space on a new branch with the .strukt/ files, uncommitted: you commit them there.
        const opened = await window.strukt!.write<{ spaceId: string; branch: string }>(
          'repoConfig.openForCommit',
          { projectId: added[0].id },
        );
        // The window learns about the new space before it opens it.
        await useWorkspace.getState().load();
        if (fromSetup)
          useUi.getState().openDialog({ kind: 'setup', step: 'done', configSpaceId: opened.spaceId });
        else {
          useUi.getState().openDialog(null);
          useUi.getState().go({ space: opened.spaceId });
        }
        return;
      }
      useUi.getState().openDialog(fromSetup ? { kind: 'setup', step: 'done' } : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // Environments applies only when the repo has a long-lived branch to offer.
  const steps = found && envChoices(found).length === 0 ? STEPS.filter((s) => s.id !== 'envs') : STEPS;
  const index = steps.findIndex((s) => s.id === step);
  const cloning = step === 'repo' && !found && repoAction !== null;
  const canContinue =
    step === 'repo'
      ? cloning || (Boolean(found) && rows.some((r) => !r.added))
      : step === 'projects'
        ? kept.length > 0 && kept.every((r) => r.name.trim())
        : true;
  const last = step === 'review';
  const whole = rows.find((r) => r.wholeRepo);
  const apps = rows.filter((r) => !r.wholeRepo && !r.leftOut);
  const leftOut = rows.filter((r) => r.leftOut);
  const HEADINGS: Record<StepId, [string, ReactNode]> = {
    repo: ['Which repository?', 'Strukt reads it and proposes projects. Nothing in the repo changes.'],
    projects: [
      found ? `Projects in ${found.name}` : 'Projects',
      found?.detection.monorepo
        ? 'Each item you check becomes a project in the sidebar. Use the whole repo for work across apps, and an app for work inside it.'
        : 'This repo becomes one project in the sidebar.',
    ],
    commands: [
      'Commands',
      'Read from package.json. Setup installs dependencies, Run starts the app, Checks run before a push.',
    ],
    envs: [
      'Environments',
      <>
        Main is based on <code>{found?.defaultBranch}</code> and used for new work. A long-lived branch can be
        an environment too.
      </>,
    ],
    review: [
      'Review',
      found ? (
        <>
          {kept.length} project{kept.length === 1 ? '' : 's'} will be added from {found.name}, each with a
          Main environment based on <code>{found.defaultBranch}</code>.
        </>
      ) : null,
    ],
  };
  const [headTitle, headText] = HEADINGS[step];

  return (
    <Wizard
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title="Add a project"
      icon={<FolderGit2 size={16} />}
      closeLabel={fromSetup ? 'Back to setup' : 'Close'}
      steps={steps}
      step={step}
      onStep={setStep}
      note="Everything here can be changed later in the project settings."
      heading={
        <>
          <h3>{headTitle}</h3>
          {headText ? <p>{headText}</p> : null}
        </>
      }
      busy={busy}
      footer={
        <WizardFooter
          {...(index > 0 ? { onBack: () => setStep(steps[index - 1]!.id) } : {})}
          backDisabled={busy}
          next={{
            label: cloning
              ? repoAction.label
              : last
                ? `Add ${kept.length} project${kept.length === 1 ? '' : 's'}`
                : 'Continue',
            onClick: () => {
              if (cloning) {
                advance.current = true;
                return repoAction.run();
              }
              return last ? void create() : setStep(steps[index + 1]!.id);
            },
            disabled: !canContinue,
            loading: (busy && last) || (cloning && repoAction.working),
          }}
        />
      }
    >
      {step === 'repo' ? (
        <>
          <RepoPicker
            code={code}
            onCode={setCode}
            canClone={canClone}
            found={found}
            onFound={take}
            onAction={setRepoAction}
          />
          {canClone && !found ? (
            <p className={styles.mut}>
              <button
                type="button"
                className={styles.link}
                onClick={() => useUi.getState().openDialog({ kind: 'createProject' })}
              >
                Start a new app instead
              </button>
            </p>
          ) : null}
          {found ? (
            <Card className={styles.facts}>
              <Fact label="Folder">
                <code>{tilde(found.root)}</code>
              </Fact>
              <Fact label="Kind">
                {found.detection.monorepo ? 'Monorepo' : 'Single repo'}, {found.detection.packageManager}
              </Fact>
              <Fact label="Default branch">
                <code>{found.defaultBranch}</code>
              </Fact>
              <Fact label="Remote">{found.remoteUrl ? <code>{found.remoteUrl}</code> : 'None'}</Fact>
              <Fact label="Code host">{found.codeHostProvider ?? 'None. Link one later'}</Fact>
              {rows.every((r) => r.added) ? (
                <p className={styles.warn}>Every project in this repo is already added.</p>
              ) : null}
            </Card>
          ) : null}
        </>
      ) : null}

      {step === 'projects' && found ? (
        <>
          {whole ? (
            <>
              {found.detection.monorepo ? <Label>Whole repo</Label> : null}
              <Card className={styles.list}>
                <ProjectRow
                  r={whole}
                  update={update}
                  detail="Work across apps, shared config, the root scripts"
                />
              </Card>
            </>
          ) : null}
          {apps.length ? (
            <>
              <Label>
                Apps in {found.name} ({apps.length})
              </Label>
              <Card className={styles.list}>
                {apps.map((r) => (
                  <ProjectRow key={r.appPath} r={r} update={update} nested />
                ))}
              </Card>
            </>
          ) : null}
          {leftOut.length ? (
            <>
              <Label>Left out ({leftOut.length})</Label>
              <Card className={styles.list}>
                {leftOut.map((r) => (
                  <ProjectRow key={r.appPath} r={r} update={update} nested />
                ))}
              </Card>
            </>
          ) : null}
          {Object.keys(found.saved ?? {}).length ? (
            <p className={styles.mut}>
              Names and commands marked “from the repo” come from its .strukt/ folder.
            </p>
          ) : null}
        </>
      ) : null}

      {step === 'commands' ? (
        <>
          <div className={styles.cmds}>
            <div className={styles.cmdHead} aria-hidden="true">
              <span>Project</span>
              <span>Setup</span>
              <span>Run</span>
              <span>Checks</span>
            </div>
            {kept.map((r) => (
              <div key={r.appPath} className={styles.cmdRow}>
                <b>{r.name}</b>
                {(['setup', 'run', 'checks'] as const).map((k) => (
                  <Input
                    key={k}
                    className={styles.mono}
                    value={r.commands[k] ?? ''}
                    placeholder={
                      k === 'setup' && r.inheritsSetup
                        ? `Whole repo's: ${whole?.commands.setup || 'none'}`
                        : k === 'run'
                          ? 'Nothing to run'
                          : k === 'checks'
                            ? 'No checks'
                            : 'No setup'
                    }
                    title={
                      k === 'setup' && r.inheritsSetup
                        ? `Left empty, ${r.name} installs with the whole repo's setup. Type a command to use its own.`
                        : undefined
                    }
                    aria-label={`${k} command for ${r.name}`}
                    onChange={(e) => update(r.appPath, { commands: { ...r.commands, [k]: e.target.value } })}
                  />
                ))}
              </div>
            ))}
          </div>
          {kept.some((r) => r.inheritsSetup) ? (
            <p className={styles.mut}>An empty Setup uses the whole repo&apos;s setup.</p>
          ) : null}
        </>
      ) : null}

      {step === 'envs' && found ? (
        <>
          <Card className={styles.list}>
            <div className={styles.row}>
              <span className={styles.nm}>
                <b>Main</b>
                <small>Based on {found.defaultBranch}, used for new work</small>
              </span>
              <Toggle checked disabled onChange={() => {}} aria-label="Main" />
            </div>
            {envChoices(found).map((b) => (
              <div key={b.branch} className={styles.row}>
                <span className={styles.nm}>
                  <b>{b.name}</b>
                  <small>
                    {b.found.startsWith('in the repo’s')
                      ? `Based on ${b.branch}, saved in the repo’s .strukt/`
                      : `Long-lived branch ${b.branch} found ${b.found}`}
                  </small>
                </span>
                <Toggle
                  checked={envs[b.branch] ?? false}
                  onChange={(on) => {
                    setEnvsTouched(true);
                    setEnvs((e) => ({ ...e, [b.branch]: on }));
                  }}
                  aria-label={b.name}
                />
              </div>
            ))}
          </Card>
        </>
      ) : null}

      {step === 'review' && found ? (
        <>
          <Card className={styles.list}>
            {kept.map((r) => (
              <div key={r.appPath} className={styles.row}>
                <ProjectAvatar project={avatarOf(r)} />
                <span className={styles.nm}>
                  <b>{r.name}</b>
                  <small>
                    {where(r)}
                    {r.commands.run ? `, runs ${r.commands.run}` : ''}
                  </small>
                </span>
              </div>
            ))}
          </Card>
          <Label>Save the project settings</Label>
          <div className={styles.saveCards} role="radiogroup" aria-label="Save the project settings">
            {(
              [
                ['local', 'Only on this Mac', 'Just for you. You can commit it later.'],
                ['repo', 'In the repo', 'Adds the files to the config space for you to commit and share.'],
              ] as const
            ).map(([id, title, text]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={saveTo === id}
                className={clsx(styles.saveCard, saveTo === id && styles.saveOn)}
                onClick={() => setSaveTo(id)}
              >
                <span className={styles.radio} aria-hidden="true" />
                <span>
                  <b>{title}</b>
                  <small>{text}</small>
                </span>
              </button>
            ))}
          </div>
          <p className={styles.mut}>Spaces go to Strukt&apos;s own folder, never inside the repo.</p>
        </>
      ) : null}

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </Wizard>
  );
}

/** One project you can keep: an app of a monorepo sits under the whole repo. */
function ProjectRow({
  r,
  update,
  nested,
  detail,
}: {
  r: Row;
  update: (appPath: string, patch: Partial<Row>) => void;
  nested?: boolean;
  detail?: string;
}) {
  return (
    <label className={clsx(styles.row, nested && styles.nested)}>
      <input
        type="checkbox"
        checked={r.keep || r.added}
        disabled={r.added}
        onChange={(e) => update(r.appPath, { keep: e.target.checked })}
        aria-label={`Add ${where(r)}`}
      />
      <ProjectAvatar project={avatarOf(r)} />
      <span className={styles.nm}>
        <b>{r.appPath === '.' ? 'Whole repo' : r.appPath}</b>
        <small>
          {r.added
            ? 'Already a project'
            : r.leftOut && !r.keep
              ? `Left out: ${r.leftOut} Check it to add it anyway.`
              : r.fromRepo
                ? 'From the repo’s .strukt/'
                : (detail ?? iconText(r))}
        </small>
      </span>
      <Input
        className={styles.name}
        value={r.name}
        disabled={r.added || !r.keep}
        aria-label={`Name for ${where(r)}`}
        onChange={(e) => update(r.appPath, { name: e.target.value })}
      />
    </label>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.fact}>
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}
