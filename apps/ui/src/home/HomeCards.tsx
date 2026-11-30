import { ruleLabel } from '../ai/InboxCards';
import { Button, Label, Meta, Spinner, Select } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { Check, ChevronRight, CircleAlert, X } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { stateOf, type Space } from '../data/sample';
import { stateWordOf } from './StatePill';
import { useWorkspace } from '../data/workspace';
import { ProjectAvatar, StatusDot } from '../shell/Avatar';
import { useUi } from '../store';
import { Markdown } from '../ai/Markdown';
import styles from './Home.module.css';
import type { HomeAction, HomeSpaceRef } from './types';
import { useHome } from './useHome';
import { PromptField } from '../ai/PromptField';
import { useAutonomyPick } from '../ai/Autonomy';
import {
  AUTONOMY_HINT,
  AUTONOMY_LABEL,
  AUTONOMY_LEVELS,
  DEFAULT_AUTONOMY,
  type AutonomyLevel,
} from '@strukt/shared/browser';

/** `code` and **bold** inside a line. */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)
        .map((p, i) =>
          p.startsWith('`') && p.endsWith('`') && p.length > 2 ? (
            <code key={i}>{p.slice(1, -1)}</code>
          ) : p.startsWith('**') && p.endsWith('**') && p.length > 4 ? (
            <b key={i}>{p.slice(2, -2)}</b>
          ) : (
            <Fragment key={i}>{p}</Fragment>
          ),
        )}
    </>
  );
}

/** Paragraphs and `- ` bullet lists, as Home writes them. */
export function Rich({ text }: { text: string }) {
  return <Markdown text={text} />;
}

/** A space from the workspace, or the timeline's own copy while the workspace catches up. */
function useSpace(id: string, fallback?: HomeSpaceRef): Space | null {
  const space = useWorkspace((s) => s.spaces.find((x) => x.id === id) ?? s.archived.find((x) => x.id === id));
  if (space) return space;
  if (!fallback) return null;
  const status: Space['status'] =
    fallback.status === 'setting_up' || fallback.status === 'new'
      ? 'setup'
      : fallback.status === 'working'
        ? 'working'
        : fallback.status === 'in_review'
          ? 'review'
          : fallback.status === 'done'
            ? 'done'
            : 'idle';
  return { id, projectId: fallback.projectId, title: fallback.title, status, branch: fallback.branch };
}

function SpaceRow({ id, fallback }: { id: string; fallback?: HomeSpaceRef }) {
  const space = useSpace(id, fallback);
  const project = useWorkspace((s) => s.projects.find((p) => p.id === space?.projectId));
  const go = useUi((s) => s.go);
  if (!space) return null;
  const st = stateOf(space);
  return (
    <button type="button" className={styles.er} onClick={() => go({ space: space.id })}>
      {project ? <ProjectAvatar project={project} size={18} /> : null}
      <span className={styles.erTitle}>{space.title}</span>
      {space.ticket ? <span className={styles.tk}>{space.ticket}</span> : null}
      <span className={styles.state}>
        <StatusDot status={st} />
        {stateWordOf(space)}
      </span>
    </button>
  );
}

/** Spaces a brief or digest is about, as rows that open them. */
export function SpaceRows({ ids, spaces }: { ids: string[]; spaces: HomeSpaceRef[] }) {
  if (!ids.length) return null;
  return (
    <div className={styles.embed}>
      {ids.map((id) => (
        <SpaceRow key={id} id={id} fallback={spaces.find((s) => s.id === id)} />
      ))}
    </div>
  );
}

/** A space Home just created, with what it is doing now. */
export function LiveTile({ id, fallback }: { id: string; fallback?: HomeSpaceRef }) {
  const space = useSpace(id, fallback);
  const project = useWorkspace((s) => s.projects.find((p) => p.id === space?.projectId));
  const go = useUi((s) => s.go);
  if (!space) return null;
  const st = stateOf(space);
  const now =
    space.status === 'setup'
      ? `Setting up: ${space.engine?.setupStep ?? 'worktree, dependencies, ports'}…`
      : space.status === 'blocked' && space.engine?.sealedReview
        ? 'Check the branch: it changes sealed files'
        : space.status === 'blocked'
          ? `Setup failed${space.engine?.setupError ? `: ${space.engine.setupError}` : ''}`
          : space.status === 'working'
            ? `Working${space.engine?.phase ? ` (${space.engine.phase})` : ''}, reading the brief`
            : stateWordOf(space);
  return (
    <div className={styles.livetile}>
      {project ? <ProjectAvatar project={project} size={24} /> : null}
      <div className={styles.ltText}>
        <b>{space.title}</b>
        <div>{now}</div>
      </div>
      <span className={styles.state}>
        <StatusDot status={st} />
        {stateWordOf(space)}
      </span>
      <Button variant="primary" size="sm" onClick={() => go({ space: space.id })}>
        Open space <ChevronRight size={14} aria-hidden />
      </Button>
    </div>
  );
}

export function Receipt({ items }: { items: string[] }) {
  return (
    <div className={styles.receipt}>
      {items.map((t) => (
        <span key={t}>
          <Check aria-hidden />
          {t}
        </span>
      ))}
    </div>
  );
}

const valueText = (v: unknown): string =>
  v === null || v === undefined
    ? '—'
    : typeof v === 'string'
      ? v
      : typeof v === 'number' || typeof v === 'boolean'
        ? String(v)
        : JSON.stringify(v);

export function Decided({ action }: { action: HomeAction }) {
  if (action.status === 'running')
    return (
      <span className={styles.decided}>
        <Spinner /> Running…
      </span>
    );
  if (action.status === 'done')
    return (
      <span className={clsx(styles.decided, styles.ok)}>
        <Check aria-hidden /> Confirmed and done
      </span>
    );
  if (action.status === 'declined')
    return (
      <span className={styles.decided}>
        <X aria-hidden /> Declined. Nothing ran.
      </span>
    );
  return (
    <span className={clsx(styles.decided, styles.bad)}>
      <CircleAlert aria-hidden /> {action.error ?? 'It failed.'}
    </span>
  );
}

/** A call Home wants to make: nothing runs until you confirm. */
export function ConfirmCard({ action }: { action: HomeAction }) {
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const [busy, setBusy] = useState(false);
  const fields = Object.entries(action.input).filter(([, v]) => v !== undefined && v !== '');
  const run = async (path: 'home.confirm' | 'home.decline', always = false) => {
    setBusy(true);
    await act(path, { actionId: action.id, ...(always ? { always: true } : {}) });
    setBusy(false);
  };
  // An MCP tool's approval can be allowed for good in this chat (R3-99c).
  const found = action.found as { tool?: unknown } | null | undefined;
  const tool = action.kind === 'approval' && typeof found?.tool === 'string' ? found.tool : null;
  return (
    <div className={styles.confirm} role="group" aria-label={`Confirm: ${action.title}`}>
      <Label className={styles.blueLabel}>Asks before it runs</Label>
      <div>
        <b className={styles.cTitle}>{action.title}</b>
        {action.found?.description ? <p className={styles.cDesc}>{action.found.description}</p> : null}
      </div>
      {fields.length ? (
        <dl className={styles.kv}>
          {fields.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{valueText(v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {action.status === 'pending' ? (
        <div className={styles.acts}>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={preview}
            onClick={() => void run('home.confirm')}
          >
            Confirm
          </Button>
          {tool ? (
            <Button
              size="sm"
              disabled={busy || preview}
              title="Runs without asking in this chat from now on. Remove it in Settings."
              onClick={() => void run('home.confirm', true)}
            >
              Always allow <code>{ruleLabel(tool)}</code>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || preview}
            onClick={() => void run('home.decline')}
          >
            Decline
          </Button>
        </div>
      ) : (
        <Decided action={action} />
      )}
    </div>
  );
}

function Field({
  label,
  value,
  note,
  onClick,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  onClick?: () => void;
}) {
  const body = (
    <>
      <small>{label}</small>
      <b>
        <span>{value}</span>
        {note ? <em>{note}</em> : null}
      </b>
    </>
  );
  return onClick ? (
    <button type="button" className={clsx(styles.field, styles.fieldBtn)} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={styles.field}>{body}</div>
  );
}

/** What Home found, then the space it would create. Created only on your click. */
export function ReadyCard({ action }: { action: HomeAction }) {
  const act = useHome((s) => s.act);
  const preview = useHome((s) => s.preview);
  const projects = useWorkspace((s) => s.projects);
  const f = action.found ?? {};
  const input = action.input as { title?: string; projectId?: string; brief?: string; stackedOn?: string };
  const [title, setTitle] = useState(input.title ?? action.title);
  const [projectId, setProjectId] = useState(input.projectId ?? '');
  const [stacked, setStacked] = useState(Boolean(input.stackedOn));
  const [brief, setBrief] = useState(input.brief ?? '');
  const [editing, setEditing] = useState<'title' | 'brief' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const pending = action.status === 'pending';
  // What the space's agent runs without asking (ADR 0058): the project's default until you pick.
  const [autonomy, setAutonomy] = useState<AutonomyLevel>(f.autonomy ?? DEFAULT_AUTONOMY);
  const { pick: pickLevel, dialog: levelDialog } = useAutonomyPick(setAutonomy);
  const projectName = projects.find((p) => p.id === projectId)?.name ?? f.project?.name ?? projectId;
  const choices = [f.project, ...(f.alternatives ?? [])].filter((p): p is { id: string; label: string } =>
    Boolean(p),
  );

  async function confirm(start: 'start' | 'set_up_and_wait' | 'queue') {
    setBusy(start);
    const edits = {
      ...(title.trim() && title.trim() !== input.title ? { title: title.trim() } : {}),
      ...(projectId && projectId !== input.projectId ? { projectId } : {}),
      ...(input.stackedOn && !stacked ? { stackedOn: null } : {}),
      ...(brief.trim() && brief.trim() !== input.brief ? { brief: brief.trim() } : {}),
      ...(autonomy !== (f.autonomy ?? DEFAULT_AUTONOMY) ? { autonomy } : {}),
    };
    await act('home.confirm', {
      actionId: action.id,
      start,
      ...(Object.keys(edits).length ? { edits } : {}),
    });
    setBusy(null);
  }

  const related = f.related ?? [];
  return (
    <>
      <dl className={styles.found}>
        <div>
          <dt>Project</dt>
          <dd>
            <Meta>
              <b>{f.project?.name ?? projectName}</b>
              {f.project?.appPath && f.project.appPath !== '.' ? (
                <span className={styles.lo}>{f.project.label.replace(/^[^(]*\(|\)$/g, '')}</span>
              ) : null}
            </Meta>
          </dd>
        </div>
        <div>
          <dt>Ticket</dt>
          <dd>{f.ticket ? `${f.ticket.key} ${f.ticket.title}` : (f.ticketNote ?? 'None')}</dd>
        </div>
        <div>
          <dt>Related</dt>
          {related.length ? (
            <dd className={styles.warn}>
              {related[0]!.reason}
              {f.stackedOn ? <> I'll base this space on its branch so they don't conflict.</> : null}
            </dd>
          ) : (
            <dd>No open space touches the same thing.</dd>
          )}
        </div>
        {f.skills?.length ? (
          <div>
            <dt>Skills</dt>
            <dd>
              {f.skills.map((s) => (
                <code key={s}>{s}</code>
              ))}
            </dd>
          </div>
        ) : null}
      </dl>
      <div className={styles.confirm} role="group" aria-label={`Ready to create ${title}`}>
        <Label className={styles.blueLabel}>Ready to create</Label>
        <div className={styles.fields}>
          {editing === 'title' && pending ? (
            <label className={styles.field}>
              <small>Name</small>
              <input
                className={styles.fieldInput}
                value={title}
                autoFocus
                onChange={(e) => setTitle(e.target.value)}
                onBlur={() => setEditing(null)}
                onKeyDown={(e) => e.key === 'Enter' && setEditing(null)}
              />
            </label>
          ) : (
            <Field
              label="Name"
              value={title}
              note={pending ? '✎' : undefined}
              {...(pending ? { onClick: () => setEditing('title') } : {})}
            />
          )}
          {pending && choices.length > 1 ? (
            <label className={styles.field}>
              <small>Project</small>
              <Select
                variant="bare"
                label="Project"
                value={projectId}
                onChange={setProjectId}
                options={choices.map((p) => ({ value: p.id, label: p.label }))}
              />
            </label>
          ) : (
            <Field label="Project" value={projectName} />
          )}
          <Field
            label="Ticket"
            value={f.ticket ? f.ticket.key : <span className={styles.lo}>No ticket</span>}
          />
          {pending && f.stackedOn ? (
            <label className={styles.field}>
              <small>Based on</small>
              <Select
                variant="bare"
                label="Based on"
                value={stacked ? 'stack' : 'base'}
                onChange={(v) => setStacked(v === 'stack')}
                options={[
                  { value: 'stack', label: f.stackedOn.branch },
                  { value: 'base', label: "The project's default base" },
                ]}
              />
            </label>
          ) : (
            <Field label="Based on" value={stacked && f.stackedOn ? f.stackedOn.branch : 'Default base'} />
          )}
          <Field
            label="Workflow"
            value={f.workflow === 'ship-draft-pr' ? 'Ship as draft PR' : (f.workflow ?? 'Free-form')}
          />
          {pending ? (
            <label className={styles.field}>
              <small>Approvals</small>
              <Select
                variant="bare"
                label="Approvals"
                value={autonomy}
                onChange={(v) => pickLevel(v as AutonomyLevel)}
                options={AUTONOMY_LEVELS.map((level) => ({
                  value: level,
                  label: AUTONOMY_LABEL[level],
                  description: AUTONOMY_HINT[level],
                }))}
              />
              {levelDialog}
            </label>
          ) : (
            <Field label="Approvals" value={AUTONOMY_LABEL[autonomy]} />
          )}
          <Field
            label="Starts"
            value="Now"
            {...(f.memoryFree !== null && f.memoryFree !== undefined
              ? { note: `${f.memoryFree}% free` }
              : {})}
          />
        </div>
        <div className={styles.brief}>
          <div className={styles.bh}>
            <Label>Brief handed to the space</Label>
            {pending ? (
              <button type="button" onClick={() => setEditing(editing === 'brief' ? null : 'brief')}>
                {editing === 'brief' ? 'Done' : 'Edit'}
              </button>
            ) : null}
          </div>
          {editing === 'brief' && pending ? (
            <PromptField aria-label="Brief" value={brief} onChange={(e) => setBrief(e.target.value)} />
          ) : (
            <Rich text={brief} />
          )}
        </div>
        {pending ? (
          <div className={styles.acts}>
            <Button
              variant="primary"
              loading={busy === 'start'}
              disabled={Boolean(busy) || preview}
              onClick={() => void confirm('start')}
            >
              Create space and start
            </Button>
            <Button
              loading={busy === 'set_up_and_wait'}
              disabled={Boolean(busy) || preview}
              onClick={() => void confirm('set_up_and_wait')}
            >
              Set up and wait
            </Button>
            <Button
              variant="ghost"
              loading={busy === 'queue'}
              disabled={Boolean(busy) || preview}
              onClick={() => void confirm('queue')}
            >
              Add to queue
            </Button>
            <Button
              variant="ghost"
              disabled={Boolean(busy) || preview}
              onClick={() => void act('home.decline', { actionId: action.id })}
            >
              Not now
            </Button>
          </div>
        ) : action.status === 'done' ? (
          <span className={clsx(styles.decided, styles.ok)}>
            <Check aria-hidden /> Created
          </span>
        ) : (
          <Decided action={action} />
        )}
      </div>
    </>
  );
}
