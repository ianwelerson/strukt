import { Button, Card, Dialog, Label, Segmented } from '@strukt/ui-kit';
import { Check, ChevronRight, Copy, FileText, Folder, Info, KeyRound } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  ConfigSpaceButton,
  ConfigSpaceDone,
  ConfigSpacePanel,
  useConfigChanged,
  useConfigSpace,
  type ConfigSpaceAdded,
} from './ConfigSpace';
import { Row } from '../settings/CatalogForm';
import { useUi } from '../store';
import v from '../views/Views.module.css';
import s from './RepoConfig.module.css';

/**
 * Saved in the repo (D18.1): the repo's `.strukt/` files, each one readable in a dialog (what it
 * holds, the file, its changes on this Mac), and the config space (ADR 0044) its changes collect
 * in before you commit them there. A screen of its own so the project settings and the project
 * page (D18.3) can both mount it.
 */

type FileState = 'in' | 'changed' | 'new' | 'deleted' | 'committed';
interface RepoFile {
  path: string;
  state: FileState;
  what: string;
  pulled: boolean;
  problem?: string;
}
export interface RepoConfigStatus {
  projectId: string;
  root: string;
  repoName: string;
  available: boolean;
  files: RepoFile[];
  pending: number;
  pulled: string[];
  problems: { path: string; reason: string }[];
  main: { branch: string | null; clean: boolean; otherChanges: number };
  branch: { suggested: string; base: string; committedOn: string | null };
  secrets: string[];
}
interface FileView {
  path: string;
  text: string | null;
  truncated: boolean;
  format: 'json' | 'yaml' | 'markdown' | 'image' | 'text';
  parts: { title: string; rows: { name: string; detail: string; secrets?: string[] }[] }[];
  unreadable?: string;
  own: boolean;
}
interface DiffLine {
  kind: '+' | '-' | ' ' | '@';
  text: string;
}

const STATE_LABEL: Record<FileState, string> = {
  in: 'In the repo',
  changed: 'Changed',
  new: 'New',
  deleted: 'Deleted',
  committed: 'Committed',
};
const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
const toCommit = (st: RepoConfigStatus) =>
  st.files.filter((f) => f.state !== 'in' && f.state !== 'committed' && !f.problem);

/** The repo's config state for a project, refreshed on demand. */
export function useRepoConfig(projectId: string) {
  const [status, setStatus] = useState<RepoConfigStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(
    () =>
      window
        .strukt!.query<RepoConfigStatus>('repoConfig.status', { projectId })
        .then((st) => {
          setStatus(st);
          setError(null);
        })
        .catch((e: unknown) => setError(errorText(e))),
    [projectId],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Edits made in the config space show here too.
  useConfigChanged(projectId, () => void refresh());
  return { status, error, refresh };
}

/** A project settings tab the file view can open (Environments, Workflow, Each space). */
export type RepoConfigTab = 'envs' | 'workflow' | 'space';

export function RepoConfigView({
  projectId,
  onOpenTab,
}: {
  projectId: string;
  /** Opens one of the project's settings tabs, for Edit on what a file holds. */
  onOpenTab?: (tab: RepoConfigTab) => void;
}) {
  const { status, error, refresh } = useRepoConfig(projectId);
  const [file, setFile] = useState<RepoFile | null>(null);
  const config = useConfigSpace(projectId);
  const [done, setDone] = useState<ConfigSpaceAdded | null>(null);

  if (error) return <p className={s.err}>{error}</p>;
  if (!status) return <p className={s.meta}>Reading .strukt/ in the repo…</p>;
  if (!status.available)
    return (
      <p className={s.lead}>
        {status.repoName} isn&apos;t on this Mac, so this project&apos;s settings stay in Strukt&apos;s
        database.
      </p>
    );
  const pending = toCommit(status);
  const cs = config.status?.available ? config.status : null;
  // A change the config space already has, as this Mac has it.
  const inSpace = (f: RepoFile) =>
    Boolean(cs?.space) && f.state !== 'in' && !f.problem && !cs!.toAdd.includes(f.path);
  const toAdd = cs ? pending.filter((f) => cs.toAdd.includes(f.path)) : pending;

  return (
    <>
      <p className={s.lead}>
        Configuration in <code>.strukt/</code> can be committed with the repo, so everyone who opens it gets
        the same setup. Secrets, usage, costs, dashboard values and approvals stay on this Mac and are never
        committed.
      </p>
      {status.pulled.length ? (
        <div className={s.pulled}>
          <Info size={14} aria-hidden />
          <span>
            A pull changed {status.pulled.map((p) => `.strukt/${p}`).join(', ')}. New MCP servers and
            dashboard calls wait for you to confirm them.
          </span>
          <Button
            size="sm"
            onClick={() =>
              void window.strukt!.write('repoConfig.seen', { projectId }).then(() => void refresh())
            }
          >
            Got it
          </Button>
        </div>
      ) : null}
      {cs ? (
        <ConfigSpacePanel
          projectId={projectId}
          status={cs}
          onChanged={() => {
            void config.refresh();
            void refresh();
          }}
        />
      ) : null}
      <Card className={s.panel}>
        <div className={s.head}>
          <Label>.strukt/ in {status.repoName}</Label>
          <span className={s.meta}>
            {toAdd.length
              ? `${toAdd.length} not in the config space`
              : pending.length
                ? 'All in the config space'
                : 'Up to date'}
          </span>
        </div>
        {status.files.map((f) => (
          <button
            key={f.path}
            type="button"
            aria-label={`View .strukt/${f.path}`}
            className={`${s.file} ${s[f.problem ? 'problem' : inSpace(f) ? 'inSpace' : f.state] ?? ''}`}
            onClick={() => setFile(f)}
          >
            <span className={s.name}>
              <FileText size={14} aria-hidden />
              <span>
                <code>{f.path}</code>
                <small className={s.what}>{f.problem ?? f.what}</small>
              </span>
            </span>
            <span className={s.state}>
              {f.problem
                ? 'Not config'
                : f.pulled
                  ? 'Changed by a pull'
                  : inSpace(f)
                    ? 'In the config space'
                    : STATE_LABEL[f.state]}
            </span>
            <span className={s.view}>
              View <ChevronRight size={14} aria-hidden />
            </span>
          </button>
        ))}
        <div className={`${s.file} ${s.local}`}>
          <span className={s.name}>
            <Folder size={14} aria-hidden />
            <span>
              <code>local/</code>
              <small className={s.what}>Space notes, briefs, tickets, evidence. Never committed</small>
            </span>
          </span>
          <span className={s.state}>Ignored</span>
          <span />
        </div>
      </Card>
      <div className={v.fgroup}>
        <Label>Kept on this Mac only</Label>
        <Row
          label="Secrets"
          hint={
            status.secrets.length
              ? `${status.secrets.join(', ')}. In the Keychain. The repo only names them.`
              : 'Keys and sign-ins stay in the Keychain. The repo only names them.'
          }
        >
          <span className={s.meta}>{status.secrets.length} in the Keychain</span>
        </Row>
        <Row label="Usage, costs and dashboard values" hint="In Strukt's database. Never in .strukt/.">
          <span className={s.meta}>Local</span>
        </Row>
        <Row
          label="Approvals"
          hint="Which MCP servers and dashboard calls you confirmed on this Mac. A teammate confirms them on theirs."
        >
          <span className={s.meta}>Local</span>
        </Row>
      </div>
      <div className={s.bar}>
        {done ? (
          <ConfigSpaceDone added={done} />
        ) : status.branch.committedOn && !pending.length ? (
          <span className={s.meta}>
            <Check size={14} aria-hidden /> Committed on <code>{status.branch.committedOn}</code>. Open a
            draft PR from its space when you are ready.
          </span>
        ) : (
          <span className={s.meta}>
            <Info size={14} aria-hidden /> Changes collect in the project&apos;s config space. You commit them
            there and open a draft PR. Nothing is pushed.
          </span>
        )}
        <ConfigSpaceButton
          projectId={projectId}
          variant="primary"
          onDone={(added) => {
            setDone(added);
            void refresh();
            void config.refresh();
          }}
        />
      </div>
      {file ? (
        <FileDialog
          projectId={projectId}
          file={file}
          committedOn={status.branch.committedOn}
          onClose={() => setFile(null)}
          {...(onOpenTab ? { onOpenTab } : {})}
        />
      ) : null}
    </>
  );
}

type FileTab = 'holds' | 'file' | 'changes';

/** Where a part of a file is changed in Strukt: a project page tab or a settings tab. */
function editTarget(
  part: string,
  own: boolean,
): { label: string; page?: 'connections' | 'dashboards'; tab?: RepoConfigTab } | null {
  if (part === 'MCP servers') return { label: 'Edit in Connections', page: 'connections' };
  if (part === 'API sources') return { label: 'Edit in Connections', page: 'connections' };
  if (part === 'Dashboard' || part === 'Calls') return { label: 'Open in Dashboards', page: 'dashboards' };
  if (part === 'Phases' || part === 'Workflow') return { label: 'Edit in Workflow', tab: 'workflow' };
  if (own && part === 'Environments') return { label: 'Edit in Environments', tab: 'envs' };
  if (own && part === 'Commands') return { label: 'Edit in Each space', tab: 'space' };
  return null;
}

/**
 * One `.strukt/` file, sized for reading: what it holds (servers, dashboard calls, workflow
 * phases, environments, settings), the file itself, and its changes on this Mac.
 */
function FileDialog({
  projectId,
  file,
  committedOn,
  onClose,
  onOpenTab,
}: {
  projectId: string;
  file: RepoFile;
  committedOn: string | null;
  onClose: () => void;
  onOpenTab?: (tab: RepoConfigTab) => void;
}) {
  const [view, setView] = useState<FileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<DiffLine[] | null>(null);
  const changed = file.state !== 'in';
  const [tab, setTab] = useState<FileTab | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    window
      .strukt!.query<FileView>('repoConfig.file', { projectId, path: file.path })
      .then((v) => live && setView(v))
      .catch((e: unknown) => live && setError(errorText(e)));
    if (changed)
      window
        .strukt!.query<{ lines: DiffLine[] }>('repoConfig.diff', { projectId, path: file.path })
        .then((d) => live && setDiff(d.lines))
        .catch(() => live && setDiff([]));
    return () => {
      live = false;
    };
  }, [projectId, file.path, changed]);
  // What it holds first when there is something to show, else the file.
  const shown: FileTab = tab ?? (view && !view.parts.length ? 'file' : 'holds');
  const options: { value: FileTab; label: string }[] = [
    ...(view?.parts.length ? [{ value: 'holds' as const, label: 'What it holds' }] : []),
    { value: 'file', label: 'File' },
    ...(changed ? [{ value: 'changes' as const, label: 'Changes on this Mac' }] : []),
  ];
  const go = (target: NonNullable<ReturnType<typeof editTarget>>) => {
    onClose();
    if (target.page) useUi.getState().go({ project: projectId, tab: target.page });
    else if (target.tab) onOpenTab?.(target.tab);
  };
  const lines = view?.text?.replace(/\n$/, '').split('\n') ?? [];
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`.strukt/${file.path}`}
      description={file.problem ?? file.what}
      width={960}
      closeLabel="Close"
      footer={
        <>
          <span className={s.meta} style={{ flex: 1 }}>
            {file.problem
              ? 'Not config'
              : file.pulled
                ? 'Changed by a pull'
                : file.state === 'committed'
                  ? `Committed on ${committedOn ?? 'a branch'}`
                  : STATE_LABEL[file.state]}
          </span>
        </>
      }
    >
      <div className={s.fileBar}>
        {view ? (
          <Segmented
            label="Show"
            value={shown}
            onChange={setTab}
            options={options.length > 1 ? options : [{ value: 'file', label: 'File' }]}
          />
        ) : (
          <span />
        )}
        {view?.text != null ? (
          <Button
            size="sm"
            variant="ghost"
            icon={copied ? <Check size={14} /> : <Copy size={14} />}
            onClick={() =>
              void navigator.clipboard
                ?.writeText(view.text ?? '')
                .then(() => setCopied(true))
                .catch(() => setCopied(false))
            }
          >
            {copied ? 'Copied' : 'Copy file'}
          </Button>
        ) : null}
      </div>
      <div className={s.fileBody}>
        {error ? (
          <p className={s.err}>{error}</p>
        ) : !view ? (
          <p className={s.meta}>Reading .strukt/{file.path}…</p>
        ) : shown === 'holds' ? (
          <div className={s.parts}>
            {view.unreadable ? <p className={s.err}>{view.unreadable}</p> : null}
            {view.parts.map((part) => {
              const target = editTarget(part.title, view.own);
              return (
                <section key={part.title} className={s.part} aria-label={part.title}>
                  <div className={s.partHead}>
                    <Label>{part.title}</Label>
                    <span className={s.meta}>{part.rows.length}</span>
                    {target && (target.page || onOpenTab) ? (
                      <Button size="sm" variant="ghost" onClick={() => go(target)}>
                        {target.label}
                      </Button>
                    ) : null}
                  </div>
                  <Card className={s.rows}>
                    {part.rows.map((row, i) => (
                      <div key={`${row.name}-${i}`} className={s.prow}>
                        <b>{row.name}</b>
                        <code>{row.detail}</code>
                        {row.secrets?.length ? (
                          <span className={s.secrets}>
                            <KeyRound size={12} aria-hidden />
                            {row.secrets.join(', ')} in each Mac&apos;s Keychain
                          </span>
                        ) : null}
                      </div>
                    ))}
                  </Card>
                </section>
              );
            })}
            {view.parts.some((p) => ['MCP servers', 'API sources', 'Calls'].includes(p.title)) ? (
              <p className={s.meta}>
                <Info size={14} aria-hidden /> Nothing here runs until you confirm the exact command, URL or
                call on this Mac. A teammate confirms them on theirs.
              </p>
            ) : null}
          </div>
        ) : shown === 'file' ? (
          view.text === null ? (
            <p className={s.meta}>
              {view.format === 'image' ? 'An image. Open it from the repo to see it.' : 'Not on this Mac.'}
            </p>
          ) : (
            <div className={s.code} role="region" aria-label="File">
              {lines.map((l, i) => (
                <div key={i} className={s.cline}>
                  <span aria-hidden>{i + 1}</span>
                  <code>{l}</code>
                </div>
              ))}
              {view.truncated ? <p className={s.meta}>Only the first part of a long file shows.</p> : null}
            </div>
          )
        ) : (
          <div className={s.diff} role="region" aria-label="Changes on this Mac">
            {diff && diff.length ? (
              diff.map((l, i) => (
                <div
                  key={i}
                  className={`${s.line} ${l.kind === '+' ? s.add : l.kind === '-' ? s.del : l.kind === '@' ? s.hunk : ''}`}
                >
                  <span>{l.kind === '@' ? '' : l.kind}</span>
                  <code>{l.text}</code>
                </div>
              ))
            ) : (
              <p className={s.meta}>{diff ? 'No changes on this Mac.' : 'Reading the changes…'}</p>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
