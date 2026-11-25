/**
 * A tracker item's priority, assignee and title in Work (item 19): each control opens a confirm
 * first, nothing is written until you confirm, keeping it writes nothing, and a refusal shows in
 * the confirm. Home's confirmation card for the same change runs nothing until you confirm.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StruktBridge } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '../src/data/workspace';
import { ConfirmCard } from '../src/home/HomeCards';
import { useHome } from '../src/home/useHome';
import type { HomeAction } from '../src/home/types';
import { ItemFields } from '../src/work/ItemFields';
import type { WorkCard } from '../src/work/types';
import { useWork } from '../src/work/useWork';

const CARD: WorkCard = {
  id: 'item:linear:HBR-12',
  column: 'todo',
  title: 'Rate limit the export',
  provider: 'linear',
  key: 'HBR-12',
  url: 'https://linear.app/x/issue/HBR-12',
  projectId: null,
  status: 'Todo',
  statusType: 'todo',
  priority: { level: 'medium', name: 'Medium' },
  estimate: null,
  labels: [],
  workItemId: 'linear:HBR-12',
  queueItemId: null,
  spaceId: null,
  spaceStatus: null,
  position: null,
  waitingOn: [],
  blockedBy: [],
  runMode: null,
  startOption: null,
  cameBack: false,
  iteration: null,
  suggestion: null,
  edits: ['priority', 'title', 'assignee'],
  updatedAt: 0,
};
const PEOPLE = [
  { id: 'u-me', name: 'Dev Example', email: 'dev@example.invalid', me: true },
  { id: 'u-sam', name: 'Sam Rivera', email: 'sam@example.invalid' },
];

let write: ReturnType<typeof vi.fn>;
let refuse: string | null;
beforeEach(() => {
  refuse = null;
  write = vi.fn(async () => {
    if (refuse) throw new Error(refuse);
    return {};
  });
  window.strukt = {
    query: vi.fn(async (path: string) =>
      path === 'work.assignees'
        ? PEOPLE
        : path === 'work.board'
          ? {
              cards: [CARD],
              sources: [],
              counts: {},
              slots: { mode: 'auto', limit: 2, used: 0 },
              paused: false,
            }
          : [],
    ),
    write,
  } as unknown as StruktBridge;
  useWorkspace.setState({ source: 'engine' });
  useWork.setState({ error: null, toast: null });
});
afterEach(() => {
  delete window.strukt;
  useWorkspace.setState({ source: 'sample' });
});

const writes = () => write.mock.calls.filter(([path]) => String(path).startsWith('work.set'));

describe("A tracker item's fields in Work", () => {
  it('shows its priority, assignee and Rename, with no undefined', async () => {
    const { container } = render(<ItemFields item={CARD} />);
    expect(screen.getByRole('button', { name: 'Priority: Medium. Change it' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Assignee: you. Change it' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy();
    expect(container.textContent).not.toContain('undefined');
  });

  it('shows nothing for a tracker that cannot change fields', () => {
    const { container } = render(<ItemFields item={{ ...CARD, edits: [] }} />);
    expect(container.textContent).toBe('');
  });

  it('changes the priority only after you confirm it', async () => {
    const user = userEvent.setup();
    render(<ItemFields item={CARD} />);
    await user.click(screen.getByRole('button', { name: 'Priority: Medium. Change it' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Urgent' }));
    const dialog = await screen.findByRole('dialog', { name: "Change HBR-12's priority to Urgent?" });
    expect(dialog.textContent).toContain('Linear shows it as Medium now.');
    expect(dialog.textContent).not.toContain('undefined');
    expect(writes()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Change to Urgent' }));
    await waitFor(() =>
      expect(writes()).toEqual([['work.setPriority', { workItemId: 'linear:HBR-12', priority: 'urgent' }]]),
    );
  });

  it('writes nothing when you keep it as it is', async () => {
    const user = userEvent.setup();
    render(<ItemFields item={CARD} />);
    await user.click(screen.getByRole('button', { name: 'Assignee: you. Change it' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /Sam Rivera/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Assign HBR-12 to Sam Rivera?' });
    expect(dialog.textContent).toContain("It leaves your Work once it's theirs.");
    await user.click(within(dialog).getByRole('button', { name: 'Keep it as it is' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes()).toEqual([]);
  });

  it('renames after you confirm, and shows a refusal in the confirm', async () => {
    const user = userEvent.setup();
    render(<ItemFields item={CARD} />);
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename HBR-12?' });
    const go = within(dialog).getByRole('button', { name: 'Rename in Linear' });
    // Unchanged: nothing to confirm yet.
    expect((go as HTMLButtonElement).disabled).toBe(true);
    const field = within(dialog).getByRole('textbox', { name: 'New title' });
    await user.clear(field);
    await user.type(field, 'Rate limit exports per key');
    refuse = "Linear refused: you don't have permission to change this issue. Nothing was changed.";
    await user.click(go);
    expect((await within(dialog).findByRole('alert')).textContent).toBe(refuse);
    expect(screen.getByRole('dialog', { name: 'Rename HBR-12?' })).toBeTruthy();
    refuse = null;
    await user.click(go);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(writes().at(-1)).toEqual([
      'work.setTitle',
      { workItemId: 'linear:HBR-12', title: 'Rate limit exports per key' },
    ]);
  });
});

describe("Home's confirmation card for a field change", () => {
  const action: HomeAction = {
    id: 'hac_1',
    chapterId: 'hch_1',
    kind: 'call',
    path: 'work.setPriority',
    title: "Change a tracker item's priority",
    input: { workItemId: 'linear:HBR-12', priority: 'urgent' },
    found: {
      description:
        "Sets a tracker item's priority (urgent, high, medium, low or none) in its tracker, then reads it back to check it took.",
    },
    status: 'pending',
    result: null,
    error: null,
    createdAt: 0,
    decidedAt: null,
  };

  it('shows the change and runs nothing until you confirm; Decline changes nothing', async () => {
    const calls: string[] = [];
    act(() =>
      useHome.setState({
        preview: false,
        act: (async (path: string) => {
          calls.push(path);
          return undefined;
        }) as never,
      }),
    );
    const { container } = render(<ConfirmCard action={action} />);
    const card = screen.getByRole('group', { name: "Confirm: Change a tracker item's priority" });
    expect(card.textContent).toContain('linear:HBR-12');
    expect(card.textContent).toContain('urgent');
    expect(container.textContent).not.toContain('undefined');
    expect(calls).toEqual([]);
    await userEvent.click(within(card).getByRole('button', { name: 'Decline' }));
    expect(calls).toEqual(['home.decline']);
    expect(calls).not.toContain('work.setPriority');
  });
});
