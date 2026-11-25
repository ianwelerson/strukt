import { Button, Chip, Dialog, Field, Input, Select } from '@strukt/ui-kit';
import { ExternalLink, Ticket } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import { useUi } from '../store';
import styles from './CreateTicket.module.css';
import { PromptField } from '../ai/PromptField';

/** What `tickets.trackers` answers. */
export interface TicketTrackers {
  trackers: {
    id: string;
    name: string;
    containers: { id: string; name: string; key?: string; labels: string[] }[];
    preferred: string | null;
    problem: string | null;
  }[];
  cannotCreate: string[];
}

export interface CreateTicketPrefill {
  /** Link the new ticket to this space. */
  spaceId?: string;
  projectId?: string;
  title?: string;
  description?: string;
}

const clean = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

/**
 * A ticket's description from code you selected: where it is, then the lines. What the editor
 * and the AI tab prefill Create ticket with.
 */
export function selectionDescription(path: string, from: number, to: number, language: string, text: string) {
  const where = from === to ? `line ${from}` : `lines ${from}–${to}`;
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `In \`${path}\`, ${where}:\n\n${fence}${language}\n${text.replace(/\n$/, '')}\n${fence}\n`;
}

/** Mounts Create ticket while it is open. */
export function CreateTicketDialogs() {
  const dialog = useUi((s) => s.dialog);
  if (dialog?.kind !== 'createTicket') return null;
  const { kind: _kind, ...prefill } = dialog;
  return <CreateTicketDialog prefill={prefill} />;
}

/**
 * Create ticket: one dialog wherever a ticket is filed (the editor, a space's header and
 * panel, Work). Pick a connected tracker and its team or project, write the ticket, check what
 * goes where, then create it. With no tracker that can create, it says so and offers to
 * connect one.
 */
export function CreateTicketDialog({
  prefill,
  onClose,
  onCreated,
}: {
  prefill: CreateTicketPrefill;
  /** Opened by something other than the app's dialog slot (a chat's card): it closes it. */
  onClose?: () => void;
  /** The ticket was filed: what a chat's Create ticket card records. */
  onCreated?: (ticket: { key: string; url: string }) => void;
}) {
  const close = onClose ?? (() => useUi.getState().openDialog(null));
  const space = useWorkspace((s) => s.spaces.find((x) => x.id === prefill.spaceId));
  const projectId = prefill.projectId ?? space?.projectId;
  const [listed, setListed] = useState<TicketTrackers | null>(null);
  const [failed, setLoadError] = useState<string | null>(null);
  const loadError =
    typeof window !== 'undefined' && !window.strukt
      ? 'Open Strukt connected to its engine to create tickets.'
      : failed;
  const [tracker, setTracker] = useState('');
  const [container, setContainer] = useState('');
  const [title, setTitle] = useState(prefill.title ?? '');
  const [description, setDescription] = useState(prefill.description ?? '');
  const [labels, setLabels] = useState<string[]>([]);
  const [step, setStep] = useState<'write' | 'confirm' | 'done'>('write');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ key: string; url: string; linked: boolean } | null>(null);

  useEffect(() => {
    const api = window.strukt;
    if (!api) return;
    let live = true;
    api
      .query<TicketTrackers>('tickets.trackers', projectId ? { projectId } : {})
      .then((answer) => {
        if (!live) return;
        setListed(answer);
        const first = answer.trackers[0];
        if (first) {
          setTracker(first.id);
          setContainer(first.preferred ?? '');
        }
      })
      .catch((e: unknown) => live && setLoadError(clean(e)));
    return () => {
      live = false;
    };
  }, [projectId]);

  const current = listed?.trackers.find((t) => t.id === tracker);
  const place = current?.containers.find((c) => c.id === container);
  const offered = place?.labels ?? [];
  const needsPlace = Boolean(current?.containers.length) && !place;
  const ready = Boolean(current) && !needsPlace && title.trim().length > 0;
  const where = current ? (place ? `${current.name} (${place.name})` : current.name) : '';

  const trackerOptions = useMemo(
    () => (listed?.trackers ?? []).map((t) => ({ value: t.id, label: t.name })),
    [listed],
  );

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const result = await window.strukt!.write<{ ref: { key: string; url: string }; linked: boolean }>(
        'tickets.create',
        {
          tracker,
          ...(container ? { container } : {}),
          title: title.trim(),
          description,
          labels,
          ...(prefill.spaceId ? { spaceId: prefill.spaceId } : {}),
          confirmed: true,
        },
      );
      setCreated({ ...result.ref, linked: result.linked });
      setStep('done');
      onCreated?.({ key: result.ref.key, url: result.ref.url ?? '' });
      if (result.linked) void useWorkspace.getState().refresh();
    } catch (e) {
      setError(clean(e));
      setStep('write');
    } finally {
      setBusy(false);
    }
  }

  const connect = () => {
    const ui = useUi.getState();
    close();
    ui.setSettingsSection('integrations');
    ui.go({ view: 'settings' });
  };

  // Nothing to create in: say so, and offer to connect a tracker.
  if (listed && !listed.trackers.length) {
    const why = listed.cannotCreate.length
      ? `${listed.cannotCreate.join(' and ')} can’t create tickets from Strukt. Connect a tracker that can, such as Linear, or map a create tool for an MCP tracker.`
      : 'Connect a tracker, such as Linear or an MCP server mapped as a tracker, to create tickets from Strukt.';
    return (
      <Dialog
        open
        onOpenChange={(o) => (o ? undefined : close())}
        title="No tracker to create in"
        description={why}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" onClick={connect}>
              Connect a tracker
            </Button>
          </>
        }
      />
    );
  }

  if (step === 'done' && created)
    return (
      <Dialog
        open
        onOpenChange={(o) => (o ? undefined : close())}
        title={`Created ${created.key}`}
        description={created.linked && space ? `In ${where}, and linked to ${space.title}.` : `In ${where}.`}
        footer={
          <>
            {created.url ? (
              // Links leave the app: Strukt opens them in your browser.
              <a className={styles.link} href={created.url} target="_blank" rel="noreferrer">
                <ExternalLink size={14} aria-hidden="true" />
                Open in {current?.name ?? 'the tracker'}
              </a>
            ) : null}
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          </>
        }
      />
    );

  if (step === 'confirm')
    return (
      <Dialog
        open
        onOpenChange={(o) => (o ? undefined : close())}
        title={`Create this ticket in ${current?.name}?`}
        description={`It goes to ${where}${space ? ` and is linked to ${space.title}` : ''}. Others there can see it.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setStep('write')} disabled={busy}>
              Back
            </Button>
            <span style={{ flex: 1 }} />
            <Button variant="primary" loading={busy} onClick={() => void create()}>
              Create ticket
            </Button>
          </>
        }
      >
        <div className={styles.summary}>
          <b>{title.trim()}</b>
          {labels.length ? <span className={styles.meta}>Labels: {labels.join(', ')}</span> : null}
          {description.trim() ? <pre className={styles.body}>{description.trim()}</pre> : null}
        </div>
      </Dialog>
    );

  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : close())}
      title="Create ticket"
      description={space ? `Linked to ${space.title} once it’s created.` : undefined}
      width={560}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={!ready} onClick={() => setStep('confirm')}>
            Review ticket
          </Button>
        </>
      }
    >
      {loadError ? (
        <p className={styles.error} role="alert">
          {loadError}
        </p>
      ) : !listed ? (
        <p className={styles.meta} role="status">
          Finding your trackers…
        </p>
      ) : (
        <div className={styles.form}>
          <div className={styles.row}>
            <Field label="Tracker">
              {({ id }) => (
                <Select
                  id={id}
                  label="Tracker"
                  value={tracker}
                  options={trackerOptions}
                  onChange={(v) => {
                    setTracker(v);
                    setContainer(listed.trackers.find((t) => t.id === v)?.preferred ?? '');
                    setLabels([]);
                  }}
                />
              )}
            </Field>
            {current?.containers.length ? (
              <Field label="Team or project">
                {({ id }) => (
                  <Select
                    id={id}
                    label="Team or project"
                    value={container}
                    placeholder="Pick one"
                    options={current.containers.map((c) => ({
                      value: c.id,
                      label: c.key && c.key !== c.name ? `${c.name} (${c.key})` : c.name,
                    }))}
                    onChange={(v) => {
                      setContainer(v);
                      setLabels([]);
                    }}
                  />
                )}
              </Field>
            ) : null}
          </div>
          {current?.problem ? <p className={styles.meta}>Its teams didn’t load: {current.problem}</p> : null}
          <Field label="Title">
            {({ id }) => (
              <Input
                id={id}
                value={title}
                autoFocus
                maxLength={250}
                placeholder="What needs doing"
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
          </Field>
          <Field label="Description" hint="Markdown. The code you selected is in it.">
            {({ id, describedBy }) => (
              <PromptField
                id={id}
                aria-label="Description"
                aria-describedby={describedBy}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            )}
          </Field>
          {offered.length ? (
            <div className={styles.labels} role="group" aria-label="Labels">
              <span className={styles.labelsTitle}>Labels</span>
              {offered.map((l) => (
                <Chip
                  key={l}
                  icon={<Ticket size={12} aria-hidden="true" />}
                  pressed={labels.includes(l)}
                  onClick={() => setLabels((on) => (on.includes(l) ? on.filter((x) => x !== l) : [...on, l]))}
                >
                  {l}
                </Chip>
              ))}
            </div>
          ) : null}
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
