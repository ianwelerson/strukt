import { Button, Dialog, Input, Menu } from '@strukt/ui-kit';
import { ChevronDown, Flag, Pencil, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { lookOf, type WorkCard } from './types';
import { useWork } from './useWork';
import w from './Work.module.css';

type Level = 'urgent' | 'high' | 'medium' | 'low' | 'none';
const LEVELS: { value: Level; label: string }[] = [
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
  { value: 'none', label: 'No priority' },
];

interface Person {
  id: string;
  name: string;
  email?: string;
  me?: boolean;
}

/** One change waiting for your confirm. */
type Pending =
  | { kind: 'priority'; level: Level; label: string }
  | { kind: 'assignee'; person: Person }
  | { kind: 'title'; title: string };

/**
 * A tracker item's priority, assignee and title, each changed in its tracker only after you
 * confirm it. Shown where the item's details are (its Up next dialog), for trackers that can.
 */
export function ItemFields({ item }: { item: WorkCard }) {
  const act = useWork((s) => s.act);
  const edits = item.edits ?? [];
  const tracker = lookOf(item.provider ?? '').name;
  const key = item.key ?? item.title;
  const [people, setPeople] = useState<Person[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const canAssign = edits.includes('assignee');
  useEffect(() => {
    if (!canAssign || !item.workItemId || !window.strukt) return;
    let live = true;
    window.strukt
      .query<Person[]>('work.assignees', { workItemId: item.workItemId })
      .then((list) => live && setPeople(list))
      .catch(() => live && setPeople([]));
    return () => {
      live = false;
    };
  }, [canAssign, item.workItemId]);

  if (!edits.length || !item.workItemId) return null;
  const current = item.priority?.name ?? 'No priority';
  const open = (p: Pending) => {
    setError(undefined);
    setPending(p);
  };

  async function confirm() {
    if (!pending || !item.workItemId) return;
    setBusy(true);
    setError(undefined);
    try {
      if (pending.kind === 'priority')
        await act(
          'work.setPriority',
          { workItemId: item.workItemId, priority: pending.level },
          `${key} is ${pending.label} in ${tracker}`,
        );
      else if (pending.kind === 'assignee')
        await act(
          'work.setAssignee',
          { workItemId: item.workItemId, assignee: pending.person.id },
          `${key} assigned to ${pending.person.me ? 'you' : pending.person.name} in ${tracker}`,
        );
      else
        await act(
          'work.setTitle',
          { workItemId: item.workItemId, title: pending.title.trim() },
          `${key} renamed in ${tracker}`,
        );
      setPending(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const titleChanged =
    pending?.kind === 'title' && pending.title.trim() && pending.title.trim() !== item.title;
  const dialog =
    pending?.kind === 'priority'
      ? {
          title: `Change ${key}'s priority to ${pending.label}?`,
          description: `${tracker} shows it as ${current} now. Strukt reads it back to check it took.`,
          keep: `Keep ${current}`,
          go: `Change to ${pending.label}`,
        }
      : pending?.kind === 'assignee'
        ? {
            title: `Assign ${key} to ${pending.person.me ? 'you' : pending.person.name}?`,
            description: pending.person.me
              ? `${tracker} assigns it to you. Strukt reads it back to check it took.`
              : `${tracker} assigns it to ${pending.person.name}. It leaves your Work once it's theirs.`,
            keep: 'Keep it as it is',
            go: `Assign to ${pending.person.me ? 'you' : pending.person.name}`,
          }
        : pending?.kind === 'title'
          ? {
              title: `Rename ${key}?`,
              description: `The new title goes to ${tracker}. Strukt reads it back to check it took.`,
              keep: 'Keep the title',
              go: `Rename in ${tracker}`,
            }
          : null;

  return (
    <div className={w.fields} aria-label={`${key} in ${tracker}`}>
      {edits.includes('priority') ? (
        <Menu
          heading="Priority"
          trigger={
            <button type="button" className={w.sel} aria-label={`Priority: ${current}. Change it`}>
              <Flag aria-hidden="true" />
              {current}
              <ChevronDown />
            </button>
          }
          items={LEVELS.map((l) => ({
            label: l.label,
            current: (item.priority?.level ?? 'none') === l.value,
            onSelect: () => {
              if ((item.priority?.level ?? 'none') !== l.value)
                open({ kind: 'priority', level: l.value, label: l.label });
            },
          }))}
        />
      ) : null}
      {canAssign ? (
        <Menu
          heading="Assign to"
          width={260}
          trigger={
            <button type="button" className={w.sel} aria-label="Assignee: you. Change it">
              <UserRound aria-hidden="true" />
              You
              <ChevronDown />
            </button>
          }
          items={
            !window.strukt
              ? [{ label: 'Open the Strukt app to assign it', disabled: true }]
              : people === null
                ? [{ label: 'Loading people…', disabled: true }]
                : people.length
                  ? people.map((p) => ({
                      label: p.me ? `${p.name} (you)` : p.name,
                      ...(p.email ? { description: p.email } : {}),
                      current: Boolean(p.me),
                      onSelect: () => {
                        if (!p.me) open({ kind: 'assignee', person: p });
                      },
                    }))
                  : [{ label: `${tracker} lists no one to assign`, disabled: true }]
          }
        />
      ) : null}
      {edits.includes('title') ? (
        <Button
          size="sm"
          variant="ghost"
          icon={<Pencil />}
          onClick={() => open({ kind: 'title', title: item.title })}
        >
          Rename
        </Button>
      ) : null}
      {pending && dialog ? (
        <Dialog
          open
          onOpenChange={(o) => (o ? undefined : setPending(null))}
          title={dialog.title}
          description={dialog.description}
          footer={
            <>
              <Button onClick={() => setPending(null)} disabled={busy}>
                {dialog.keep}
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={pending.kind === 'title' && !titleChanged}
                onClick={() => void confirm()}
              >
                {dialog.go}
              </Button>
            </>
          }
        >
          {pending.kind === 'title' || error ? (
            <>
              {pending.kind === 'title' ? (
                <Input
                  aria-label="New title"
                  value={pending.title}
                  maxLength={250}
                  autoFocus
                  onChange={(e) => setPending({ kind: 'title', title: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && titleChanged) void confirm();
                  }}
                />
              ) : null}
              {error ? (
                <div
                  className={w.error}
                  role="alert"
                  style={{ margin: pending.kind === 'title' ? '10px 0 0' : 0 }}
                >
                  {error}
                </div>
              ) : null}
            </>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}
