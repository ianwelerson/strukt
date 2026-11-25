import { Button, Card, Combobox, Spinner, type ComboboxOption } from '@strukt/ui-kit';
import { FolderOpen, GitBranch, Search, Terminal, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspace, type RepoInspection } from '../data/workspace';
import { errorText, tilde, useJob, type JobView } from './jobs';
import styles from './Projects.module.css';
import { WhereField } from './WhereField';

interface HostRepo {
  owner: string;
  name: string;
  description: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  updatedAt: number | null;
  localPath: string | null;
}
interface HostList {
  host: string;
  hostName: string;
  repos: HostRepo[];
}

/** What the wizard's Continue does on this step while the pick still needs a clone. */
export interface RepoAction {
  label: string;
  run: () => void;
  /** The clone is running: Continue waits. */
  working: boolean;
}

/** The repos in your project folders (`codeRepos`): null with no folder. */
export type CodeRepos = NonNullable<Awaited<ReturnType<NonNullable<typeof window.strukt>['codeRepos']>>>;

/** A repo you can pick: one on this Mac, or one on the code host to clone. */
interface Choice {
  key: string;
  title: string;
  detail: string;
  /** Where it is on this Mac. */
  path: string | null;
  /** `owner/name` on the code host. */
  slug: string | null;
  /** In a project folder, so the window may read it straight away. */
  inCodeFolder: boolean;
  /** The project folder it is in. */
  folder?: string;
  /** A link or owner/name you typed, looked up when picked. */
  link?: boolean;
}

const ago = (at: number | null) => {
  if (!at) return '';
  const days = Math.floor((Date.now() - at) / 86_400_000);
  return days < 1 ? 'Changed today' : days === 1 ? 'Changed yesterday' : `Changed ${days} days ago`;
};

/** Text that names a repo on a code host: a link, a git address or owner/name. */
const looksLikeLink = (text: string) =>
  /^(https?:\/\/|git@|ssh:\/\/)/i.test(text) || /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/.test(text);

const join = (folder: string, name: string) => `${folder.replace(/\/+$/, '')}/${name}`;

/** The output of a clone or starter as it runs: its last lines, no colors. */
export function JobLog({ job, lines = 8 }: { job: JobView; lines?: number }) {
  const shown = job.lines.slice(-lines);
  return shown.length ? (
    <pre className={styles.log} aria-label={`${job.title} output`}>
      {shown.join('\n')}
    </pre>
  ) : null;
}

/** What to do when a clone or starter couldn't finish here: the command, run by hand. */
export function ManualFix({ job, intro }: { job: JobView; intro: string }) {
  if (!job.manual) return null;
  return (
    <div className={styles.fix}>
      <span className={styles.mut}>{intro}</span>
      <code className={styles.cmd}>
        cd {tilde(job.manual.cwd)} && {job.manual.command}
      </code>
    </div>
  );
}

/**
 * Add a project's "Which repository?": one search over the repos on this Mac and your repos on
 * the code host. A repo on this Mac is read at once. One that isn't offers a clone into your code
 * folder or another folder you choose, and asks for the code folder here when there is none.
 */
export function RepoPicker({
  code,
  onCode,
  canClone,
  found,
  onFound,
  onAction,
}: {
  /** The repos in your project folders: undefined while they load, null with no folder. */
  code: CodeRepos | null | undefined;
  onCode: (code: CodeRepos) => void;
  /** The engine can list and clone from your code host. */
  canClone: boolean;
  found: RepoInspection | null;
  /** The repo read for setup, or null when the pick changed to one not read yet. */
  onFound: (found: RepoInspection | null) => void;
  /** The clone Continue starts, or null when Continue has nothing to do here first. */
  onAction?: (action: RepoAction | null) => void;
}) {
  const { chooseRepo, engine } = useWorkspace();
  const app = engine !== 'browser' && Boolean(window.strukt);
  const [host, setHost] = useState<HostList | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);
  const [query, setQuery] = useState(found?.name ?? '');
  const [picked, setPicked] = useState<Choice | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState<'clone' | 'folder' | 'codeFolder' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<JobView | null>(null);
  /** Where a clone goes, when not the code folder. */
  const [where, setWhere] = useState('');
  const { job, error: followError } = useJob(started, (j) => j.inspection && onFound(j.inspection));

  useEffect(() => {
    if (!canClone) return;
    let live = true;
    window
      .strukt!.query<HostList>('projects.hostRepos')
      .then((l) => live && setHost(l))
      .catch((e) => live && setHostError(errorText(e)));
    return () => {
      live = false;
    };
  }, [canClone]);

  const hostName = host?.hostName ?? 'GitHub';

  const choices = useMemo(() => {
    const local: Choice[] = (code?.repos ?? []).map((r) => ({
      key: r.path,
      title: r.name,
      detail: `${tilde(r.path)}${r.projects ? `, ${r.projects} project${r.projects === 1 ? '' : 's'} added` : ''}`,
      path: r.path,
      slug: null,
      inCodeFolder: true,
      folder: r.folder,
    }));
    const remote: Choice[] = [];
    for (const r of host?.repos ?? []) {
      const slug = `${r.owner}/${r.name}`;
      const same = r.localPath ? local.find((l) => l.path === r.localPath) : undefined;
      if (same) same.slug = slug;
      else if (r.localPath)
        local.push({
          key: `host:${slug}`,
          title: slug,
          detail: tilde(r.localPath),
          path: r.localPath,
          slug,
          inCodeFolder: false,
        });
      else
        remote.push({
          key: `host:${slug}`,
          title: slug,
          detail: [
            r.private ? 'Private' : 'Public',
            r.fork ? 'Fork' : '',
            r.archived ? 'Archived' : '',
            ago(r.updatedAt),
          ]
            .filter(Boolean)
            .join(', '),
          path: null,
          slug,
          inCodeFolder: false,
        });
    }
    return { local, remote };
  }, [code, host]);

  // The field shows the pick: then the whole list opens again, not just the pick.
  const q = query.trim();
  const filter = q && q !== picked?.title ? q.toLowerCase() : '';
  const matches = (c: Choice) =>
    !filter || [c.title, c.slug ?? '', c.path ?? ''].some((t) => t.toLowerCase().includes(filter));
  const local = choices.local.filter(matches);
  const remote = choices.remote.filter(matches).slice(0, 50);
  const typedLink =
    canClone &&
    filter &&
    looksLikeLink(q) &&
    ![...choices.local, ...choices.remote].some((c) => c.slug?.toLowerCase() === filter);
  const shown: Choice[] = [
    ...local,
    ...remote,
    ...(typedLink
      ? [{ key: `link:${q}`, title: q, detail: '', path: null, slug: null, inCodeFolder: false, link: true }]
      : []),
  ];

  const options: ComboboxOption[] = shown.map((c) => ({
    value: c.key,
    group: c.link
      ? 'By link'
      : c.path
        ? c.folder && (code?.folders.length ?? 0) > 1
          ? `In ${tilde(c.folder)}`
          : 'On this Mac'
        : `On ${hostName}`,
    leading: (
      <span className={styles.repoIcon} aria-hidden="true">
        {(c.slug?.split('/')[1] ?? c.title).slice(0, 1).toUpperCase()}
      </span>
    ),
    label: c.link ? `Find ${c.title}` : c.title,
    description: c.link ? `Look it up on ${hostName}` : c.detail,
    trailing: c.path ? null : <span className={styles.mut}>{c.link ? '' : 'Clone'}</span>,
  }));

  /** Reads a repo on this Mac: straight from the code folder, else through the engine's copy. */
  async function read(choice: Choice) {
    setReading(true);
    try {
      if (choice.inCodeFolder && choice.path)
        onFound((await window.strukt!.inspectRepo(choice.path)) as RepoInspection);
      else {
        // The engine opens a repo it already has as it is, without a code folder.
        const done = await window.strukt!.write<JobView>('projects.clone', { repo: choice.slug });
        if (done.inspection) onFound(done.inspection);
        else setStarted(done);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReading(false);
    }
  }

  async function select(key: string) {
    const choice = shown.find((c) => c.key === key);
    if (!choice) return;
    setError(null);
    setStarted(null);
    onFound(null);
    if (choice.link) {
      setQuery(choice.title);
      setReading(true);
      try {
        const info = await window.strukt!.query<{
          owner: string;
          name: string;
          localPath: string | null;
        }>('projects.findRepo', { repo: choice.title });
        const slug = `${info.owner}/${info.name}`;
        const next: Choice = {
          key: `host:${slug}`,
          title: slug,
          detail: '',
          path: info.localPath,
          slug,
          inCodeFolder: false,
        };
        setPicked(next);
        setQuery(slug);
        if (next.path) await read(next);
      } catch (e) {
        setPicked(null);
        setError(errorText(e));
      } finally {
        setReading(false);
      }
      return;
    }
    setPicked(choice);
    setQuery(choice.title);
    if (choice.path) await read(choice);
  }

  async function chooseFolder() {
    setError(null);
    setStarted(null);
    setBusy('folder');
    try {
      const result = await chooseRepo();
      if (!result) return;
      setPicked({
        key: result.root,
        title: result.name,
        detail: '',
        path: result.root,
        slug: null,
        inCodeFolder: true,
      });
      setQuery(result.name);
      onFound(result);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function chooseCodeFolder() {
    setError(null);
    setBusy('codeFolder');
    try {
      const chosen = await window.strukt!.chooseCodeFolder();
      if (chosen)
        onCode(
          (await window.strukt!.codeRepos()) ?? {
            folder: chosen.folder,
            folders: [chosen.folder],
            repos: chosen.repos.map((r) => ({ ...r, folder: chosen.folder, projects: 0 })),
          },
        );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function clone(slug: string) {
    setError(null);
    setBusy('clone');
    try {
      const j = await window.strukt!.write<JobView>('projects.clone', {
        repo: slug,
        ...(target && target !== folder ? { folder: target } : {}),
      });
      if (j.state === 'done' && j.inspection) onFound(j.inspection);
      setStarted(j);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const remotePick = picked && !picked.path && picked.slug ? picked : null;
  const folder = code?.folder || null;
  const folders = code?.folders ?? [];
  /** Where Continue clones to: the folder you chose, else the code folder. */
  const target = where || folder || folders[0] || null;

  // Continue clones the pick (or tries again after a failed clone): the step has no button for it.
  const failed = Boolean(job && job.state !== 'running' && job.state !== 'done');
  const working = busy === 'clone' || job?.state === 'running';
  const cloneSlug = remotePick && target && (!job || failed || working) ? remotePick.slug : null;
  const cloneRef = useRef(clone);
  useEffect(() => {
    cloneRef.current = clone;
  });
  useEffect(() => {
    onAction?.(
      cloneSlug
        ? {
            label: failed ? 'Clone again' : 'Clone and continue',
            run: () => void cloneRef.current(cloneSlug),
            working,
          }
        : null,
    );
  }, [cloneSlug, failed, working, onAction]);
  const loading = code === undefined || (canClone && !host && !hostError);

  return (
    <>
      <div className={styles.pickRow}>
        <Combobox
          className={styles.grow}
          label={canClone ? `Search your repos on this Mac and ${hostName}` : 'Search the repos on this Mac'}
          placeholder={canClone ? 'Search by name, or paste a link' : 'Search by name'}
          icon={<Search size={15} />}
          value={query}
          onValueChange={setQuery}
          options={options}
          onSelect={(key) => void select(key)}
          disabled={!app}
          loading={
            code === undefined
              ? 'Looking in your code folder…'
              : canClone && !host && !hostError
                ? `Reading your repos on ${hostName}…`
                : undefined
          }
          empty={
            q
              ? canClone
                ? 'No repo matches. Paste its link, or choose its folder.'
                : 'No repo matches. Choose its folder instead.'
              : canClone || folder
                ? 'No repos yet. Paste a link, or choose a folder.'
                : 'No code folder yet. Choose the repo’s folder.'
          }
        />
        <Button
          icon={<FolderOpen size={14} />}
          loading={busy === 'folder'}
          disabled={!app}
          onClick={() => void chooseFolder()}
        >
          Choose a folder…
        </Button>
      </div>
      {!app ? <p className={styles.mut}>Adding a repo needs the Strukt app.</p> : null}
      {!picked && !found && app && !loading ? (
        <p className={styles.mut}>
          {folders.length > 1
            ? `Repos in your ${folders.length} project folders are read where they are.${canClone ? ` Ones on ${hostName} are cloned into the folder you choose.` : ''}`
            : folder
              ? `Repos in ${tilde(folder)} are read where they are.${canClone ? ` Ones on ${hostName} are cloned there.` : ''}`
              : 'Pick a repo, or choose its folder.'}
        </p>
      ) : null}

      {hostError && !picked ? (
        <Card className={styles.jobCard}>
          <p className={styles.mut}>{hostError}</p>
          <div className={styles.actions}>
            <Button
              size="sm"
              icon={<Terminal size={14} />}
              onClick={() => void window.strukt!.openTerminal('gh-auth-login')}
            >
              Sign in to the GitHub CLI…
            </Button>
          </div>
          <p className={styles.mut}>
            Or paste a token in Settings › Connections. A public repo works by link.
          </p>
        </Card>
      ) : null}

      {reading ? (
        <p className={styles.mut} role="status">
          <Spinner /> Reading {picked?.title ?? 'the repo'}…
        </p>
      ) : null}

      {job && job.state === 'running' ? (
        <Card className={styles.jobCard}>
          <div className={styles.jobHead}>
            <GitBranch size={16} aria-hidden="true" />
            <span className={styles.nm}>
              <b>Cloning {job.title}</b>
              <small>
                Into {target ? tilde(target) : 'your code folder'}. Then Strukt reads its apps, commands and
                .strukt/.
              </small>
            </span>
            <Spinner />
            <Button
              size="sm"
              variant="ghost"
              icon={<X size={14} />}
              onClick={() => void window.strukt!.write('projects.stopJob', { jobId: job.id })}
            >
              Stop
            </Button>
          </div>
          <JobLog job={job} lines={3} />
        </Card>
      ) : job && job.state !== 'done' ? (
        <Card className={styles.jobCard} role="alert">
          <div className={styles.jobHead}>
            <span className={styles.nm}>
              <b>Couldn’t clone {job.title}</b>
              <small>{job.error}</small>
            </span>
          </div>
          <ManualFix job={job} intro="Clone it yourself, then choose its folder:" />
          <div className={styles.actions}>
            <Button size="sm" icon={<FolderOpen size={14} />} onClick={() => void chooseFolder()}>
              Choose a folder…
            </Button>
          </div>
        </Card>
      ) : job && job.state === 'done' && found ? (
        <p className={styles.mut} role="status">
          {job.existing
            ? `Already on this Mac at ${tilde(found.root)}.`
            : `Cloned into ${tilde(found.root)}.`}
        </p>
      ) : remotePick && !job ? (
        <Card className={styles.cloneCard} aria-label={`Clone ${remotePick.slug}`}>
          <div className={styles.jobHead}>
            <GitBranch size={16} aria-hidden="true" />
            <span className={styles.nm}>
              <b>Not on this Mac yet.</b>
              <small>
                {target ? (
                  <>
                    Continue clones it into{' '}
                    <code>{tilde(join(target, remotePick.slug!.split('/')[1]!))}</code>
                  </>
                ) : (
                  'Strukt clones it into your code folder.'
                )}
              </small>
            </span>
          </div>
          {folder || folders.length ? (
            <WhereField value={where} onChange={setWhere} folders={folders} disabled={working} />
          ) : null}
          {target ? null : (
            <div className={styles.actions}>
              <span className={styles.into}>
                Choose your code folder first. Strukt keeps the repos it clones there.
              </span>
              <Button
                size="sm"
                variant="primary"
                icon={<FolderOpen size={14} />}
                loading={busy === 'codeFolder'}
                onClick={() => void chooseCodeFolder()}
              >
                Choose a code folder…
              </Button>
            </div>
          )}
        </Card>
      ) : null}

      {error || followError ? (
        <p className={styles.error} role="alert">
          {error ?? followError}
        </p>
      ) : null}
    </>
  );
}
