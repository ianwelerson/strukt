/**
 * Remove a project from Strukt (R3-6), never from disk or git. The dialog first checks the main
 * checkout and every space for what would stay only on this Mac: changes not committed, branches
 * no remote has, stashes. Space branches can be pushed from here, through the same push as a
 * space's own (its checks, a confirm first). Removing archives the spaces the usual way and
 * forgets the project.
 */
import { Button, Dialog, Label, Spinner } from '@strukt/ui-kit';
import { Check, CircleAlert, GitBranch, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import s from './RemoveProject.module.css';

export interface RemovalCheck {
  projectId: string;
  name: string;
  repoPath: string;
  sharedRepo: boolean;
  spaces: {
    open: { id: string; title: string; branch: string; folder: string | null }[];
    archived: number;
    busy: { id: string; title: string }[];
  };
  dirty: {
    path: string;
    label: string;
    spaceId: string | null;
    kind: 'main' | 'space';
    count: number;
    files: string[];
  }[];
  branches: {
    name: string;
    ahead: number;
    remote: string | null;
    folder: string | null;
    spaceId: string | null;
    spaceTitle: string | null;
    pushable: boolean;
    why: string | null;
  }[];
  stashes: number;
  hasRemote: boolean;
  clean: boolean;
}

type PushOutcome = { ok: true; queued: boolean } | { ok: false; error: string };

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
const tilde = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function RemoveProjectDialog({
  projectId,
  name,
  onClose,
  onRemoved,
}: {
  projectId: string;
  name: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [check, setCheck] = useState<RemovalCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Branches to push, by name. Every pushable one starts picked. */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pushed, setPushed] = useState<Record<string, PushOutcome>>({});
  const [step, setStep] = useState<'review' | 'push'>('review');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(() => {
    const b = bridge();
    if (!b) return Promise.resolve();
    return b
      .query<RemovalCheck>('projects.removeCheck', { projectId })
      .then((next) => {
        setCheck(next);
        setPicked(new Set(next.branches.filter((x) => x.pushable).map((x) => x.name)));
        setError(null);
      })
      .catch((e: unknown) => setError(errorText(e)));
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);

  const pushable = check?.branches.filter((x) => x.pushable) ?? [];
  const chosen = pushable.filter((x) => picked.has(x.name));

  async function push() {
    const b = bridge();
    if (!b) return;
    setBusy(true);
    const out: Record<string, PushOutcome> = {};
    for (const branch of chosen) {
      try {
        const r = await b.write<{ queued?: unknown }>('spaces.push', { spaceId: branch.spaceId });
        out[branch.name] = { ok: true, queued: Boolean(r && typeof r === 'object' && 'queued' in r) };
      } catch (e) {
        out[branch.name] = { ok: false, error: errorText(e) };
      }
    }
    setPushed(out);
    setStep('review');
    setBusy(false);
    await load();
  }

  async function remove() {
    const b = bridge();
    if (!b) return;
    setRemoving(true);
    setError(null);
    try {
      await b.write('projects.remove', { projectId, confirmed: true });
      onRemoved();
    } catch (e) {
      setError(errorText(e));
      setRemoving(false);
    }
  }

  if (step === 'push')
    return (
      <Dialog
        open
        onOpenChange={(o) => (o ? undefined : setStep('review'))}
        title={`Push ${plural(chosen.length, 'branch', 'branches')}?`}
        description="Each goes to the project's remote once its checks pass on that commit, the same as a space's Push."
        width={520}
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setStep('review')}>Back</Button>
            <Button variant="primary" loading={busy} onClick={() => void push()}>
              Push {plural(chosen.length, 'branch', 'branches')}
            </Button>
          </>
        }
      >
        <div className={s.list}>
          {chosen.map((x) => (
            <div key={x.name} className={`${s.item} ${s.pushRow}`}>
              <GitBranch size={14} aria-hidden />
              <code className={s.title}>{x.name}</code>
              <span className={s.meta}>{plural(x.ahead, 'commit')}</span>
            </div>
          ))}
        </div>
      </Dialog>
    );

  const busySpaces = check?.spaces.busy ?? [];
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Remove ${name} from Strukt?`}
      description="Strukt forgets the project. The repo, its branches and its .strukt/ stay on disk as they are."
      width={640}
      footer={
        <>
          <span style={{ flex: 1 }} />
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            loading={removing}
            disabled={!check || busySpaces.length > 0 || busy}
            onClick={() => void remove()}
          >
            Remove from Strukt
          </Button>
        </>
      }
    >
      {!check && !error ? (
        <p className={s.loading}>
          <Spinner /> Checking the main checkout and its spaces…
        </p>
      ) : null}
      {check ? (
        <div className={s.flow}>
          {busySpaces.length ? (
            <p className={s.warn} role="alert">
              <TriangleAlert size={14} aria-hidden />
              <span>
                {busySpaces.map((x) => x.title).join(', ')} {busySpaces.length === 1 ? 'is' : 'are'} still
                working. Stop {busySpaces.length === 1 ? 'it' : 'them'} first.
              </span>
            </p>
          ) : null}

          <section className={s.section} aria-label="Spaces">
            <Label>Spaces</Label>
            {check.spaces.open.length ? (
              <>
                <p className={s.meta}>
                  {plural(check.spaces.open.length, 'space')} {check.spaces.open.length === 1 ? 'is' : 'are'}{' '}
                  archived first, the same as Archive: changes not committed are saved in the repo, branches
                  stay and folders are removed.
                </p>
                <div className={s.list}>
                  {check.spaces.open.map((x) => (
                    <div key={x.id} className={s.item}>
                      <span className={s.title}>{x.title}</span>
                      <code className={s.path}>{x.folder ? tilde(x.folder) : x.branch}</code>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <p className={s.meta}>
                No open spaces.
                {check.spaces.archived
                  ? ` ${plural(check.spaces.archived, 'archived space')} ${check.spaces.archived === 1 ? 'is' : 'are'} forgotten. ${check.spaces.archived === 1 ? 'Its branch stays' : 'Their branches stay'} in the repo.`
                  : ''}
              </p>
            )}
          </section>

          {check.clean ? (
            <p className={s.ok}>
              <Check size={14} aria-hidden /> Nothing is left only on this Mac. Every branch is on the remote.
            </p>
          ) : null}

          {check.dirty.length ? (
            <section className={s.section} aria-label="Not committed">
              <Label>Not committed</Label>
              <div className={s.list}>
                {check.dirty.map((d) => (
                  <div key={d.path} className={s.item}>
                    <span className={s.title}>{d.kind === 'main' ? 'Main checkout' : d.label}</span>
                    <span className={s.meta}>
                      {plural(d.count, 'file')}
                      {d.kind === 'main' ? ', stays in the folder' : ', saved in the repo when archived'}
                    </span>
                    <code className={s.path} title={d.files.join('\n')}>
                      {d.files.slice(0, 3).join(', ')}
                      {d.count > 3 ? ` and ${d.count - 3} more` : ''}
                    </code>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {check.branches.length ? (
            <section className={s.section} aria-label="Not on the remote">
              <Label>Not on the remote</Label>
              {check.sharedRepo ? (
                <p className={s.meta}>
                  Other projects use this repo, so only this project’s space branches show.
                </p>
              ) : null}
              <div className={s.list}>
                {check.branches.map((x) => {
                  const result = pushed[x.name];
                  return (
                    <label key={x.name} className={s.item} data-off={!x.pushable || undefined}>
                      <input
                        type="checkbox"
                        className={s.check}
                        checked={x.pushable && picked.has(x.name)}
                        disabled={!x.pushable || busy}
                        aria-label={`Push ${x.name}`}
                        onChange={(e) =>
                          setPicked((cur) => {
                            const next = new Set(cur);
                            if (e.target.checked) next.add(x.name);
                            else next.delete(x.name);
                            return next;
                          })
                        }
                      />
                      <code className={s.title}>{x.name}</code>
                      <span className={s.meta}>
                        {plural(x.ahead, 'commit')} {x.remote ? `ahead of ${x.remote}` : 'never pushed'}
                        {x.spaceTitle ? `, ${x.spaceTitle}` : ''}
                      </span>
                      <span className={s.why}>
                        {result ? (
                          result.ok ? (
                            <span className={s.okText}>
                              <Check size={14} aria-hidden />{' '}
                              {result.queued ? 'Waits in the Outbox' : 'Pushed'}
                            </span>
                          ) : (
                            <span className={s.errText}>
                              <CircleAlert size={14} aria-hidden /> {result.error}
                            </span>
                          )
                        ) : (
                          x.why
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
              {pushable.length ? (
                <div className={s.bar}>
                  <Button
                    size="sm"
                    icon={<GitBranch size={14} />}
                    disabled={!chosen.length || busy}
                    onClick={() => setStep('push')}
                  >
                    Push selected
                  </Button>
                  <span className={s.meta}>
                    {chosen.length} of {plural(pushable.length, 'space branch', 'space branches')} picked
                  </span>
                </div>
              ) : null}
            </section>
          ) : null}

          {check.stashes ? (
            <section className={s.section} aria-label="Stashes">
              <Label>Stashes</Label>
              <p className={s.meta}>
                {plural(check.stashes, 'stash', 'stashes')} in the repo.{' '}
                {check.stashes === 1 ? 'It stays' : 'They stay'} there.
              </p>
            </section>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p className={s.errText} role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
