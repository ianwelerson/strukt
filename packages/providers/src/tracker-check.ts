/**
 * The tracker contract, run against a real tracker from inside the engine: the provider keeps
 * its own credentials there, so nothing reads the Keychain to run it. It checks the same things
 * as `describeTrackerContract` on one issue you set aside, and puts back every change it made.
 */
import { fieldEditsOf, PRIORITY_LEVELS, STATUS_TYPES, type TrackerProvider } from './tracker';

export interface TrackerCheckStep {
  name: string;
  status: 'passed' | 'failed' | 'skipped';
  detail: string;
}

export interface TrackerCheckResult {
  provider: string;
  key: string;
  passed: boolean;
  steps: TrackerCheckStep[];
  /** What it put back at the end, and anything it couldn't (to do by hand). */
  undone: { what: string; ok: boolean; detail?: string }[];
}

class Skip extends Error {}

const codeOf = (e: unknown): string | undefined =>
  e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : undefined;
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

/** The steps that change the issue. A read-only run skips them. */
export const TRACKER_CHECK_WRITES: readonly string[] = [
  'Moves a status so that reading the item back shows it',
  'Adds a comment that reads back, and takes it back',
  'Changes a priority so that reading it back shows it, and clears it',
  'Renames an item so that reading it back shows the new title',
  'Lists who can take an item, assigns it and refuses someone unknown',
];

/**
 * Runs each contract step on `key`, an issue assigned to you that the check may change. Writes
 * are a status move, a comment, a priority, a title and the assignee, each put back afterwards.
 * `readOnly` runs only the reads and changes nothing.
 */
export async function checkTracker(
  provider: TrackerProvider,
  key: string,
  options: { now?: () => number; readOnly?: boolean } = {},
): Promise<TrackerCheckResult> {
  const steps: TrackerCheckStep[] = [];
  const undos: { what: string; run: () => Promise<void> }[] = [];
  const stamp = (options.now ?? Date.now)().toString(36);

  async function step(name: string, run: () => Promise<string>): Promise<void> {
    if (options.readOnly && TRACKER_CHECK_WRITES.includes(name)) {
      steps.push({ name, status: 'skipped', detail: 'Read-only run.' });
      return;
    }
    try {
      steps.push({ name, status: 'passed', detail: await run() });
    } catch (e) {
      steps.push({ name, status: e instanceof Skip ? 'skipped' : 'failed', detail: messageOf(e) });
    }
  }
  const getItem = () => provider.getItem(key);

  await step('Says who it is signed in as', async () => {
    const me = await provider.whoami();
    check(me.name, 'It signed in as no one.');
    return `Signed in as ${me.name}.`;
  });

  await step('Lists assigned items in the normalized shape', async () => {
    const items = await provider.listAssigned();
    for (const item of items) {
      check(item.ref.provider === provider.id, `${item.ref.key} names another provider.`);
      check(/^https:\/\//.test(item.ref.url), `${item.ref.key} has no https link.`);
      check(item.title, `${item.ref.key} has no title.`);
      check(STATUS_TYPES.includes(item.status.type), `${item.ref.key} has an unknown status type.`);
      check(item.updatedAt instanceof Date, `${item.ref.key} has no update time.`);
      check(Array.isArray(item.blockedBy) && Array.isArray(item.labels), `${item.ref.key} is missing lists.`);
      check(
        !item.priority || PRIORITY_LEVELS.includes(item.priority.level),
        `${item.ref.key} has an unknown priority.`,
      );
    }
    check(
      items.some((i) => i.ref.key === key),
      `${key} isn't among the ${items.length} items assigned to you.`,
    );
    return `${items.length} assigned, ${key} among them.`;
  });

  await step('Reads its own keys and links back as keys', async () => {
    const item = await getItem();
    check(provider.parseKey(item.ref.key) === key, `${key} doesn't read back as itself.`);
    check(provider.parseKey(item.ref.url) === key, `Its link doesn't read back as ${key}.`);
    check(provider.parseKey(`see ${key} please`) === key, `${key} inside a sentence isn't found.`);
    check(provider.parseKey('nothing to see here') === null, 'Plain words read as a key.');
    return `${key} and its link read back.`;
  });

  await step('Gets an item with its description, comments and relations', async () => {
    const item = await getItem();
    check(item.ref.key === key, `Asked for ${key}, got ${item.ref.key}.`);
    check(typeof item.description === 'string', 'It has no description field.');
    check(Array.isArray(item.children), 'It has no children list.');
    for (const c of item.comments)
      check(
        typeof c.body === 'string' && c.createdAt instanceof Date && c.author,
        'A comment is missing a field.',
      );
    return `${item.comments.length} comments, ${item.children.length} children.`;
  });

  await step('Says clearly when an item does not exist', async () => {
    const missing = `${key.split('-')[0]}-999999`;
    try {
      await provider.getItem(missing);
    } catch (e) {
      check(codeOf(e) === 'NOT_FOUND', `${missing} failed with ${codeOf(e) ?? 'no code'}, not NOT_FOUND.`);
      return `${missing} is NOT_FOUND.`;
    }
    throw new Error(`${missing} was found.`);
  });

  await step('Lists statuses mapped to the normalized types', async () => {
    const item = await getItem();
    const statuses = await provider.statuses(item.container);
    const types = new Set(statuses.map((s) => s.type));
    check(
      statuses.every((s) => STATUS_TYPES.includes(s.type)),
      'A status has an unknown type.',
    );
    check(types.has('started') && types.has('done'), 'No started or no done status.');
    check(
      statuses.some((s) => s.id === item.status.id),
      `${key}'s own status isn't listed.`,
    );
    return `${statuses.length} statuses.`;
  });

  await step('Moves a status so that reading the item back shows it', async () => {
    if (!provider.capabilities.has('setStatus')) throw new Skip('It can’t set statuses.');
    const item = await getItem();
    const statuses = await provider.statuses(item.container);
    const to = statuses.find(
      (s) => s.id !== item.status.id && s.type === (item.status.type === 'started' ? 'todo' : 'started'),
    );
    check(to, `${key} has no status to move to.`);
    await provider.setStatus(key, to.id);
    undos.push({
      what: `move ${key} back to ${item.status.name}`,
      run: () => provider.setStatus(key, item.status.id),
    });
    check((await getItem()).status.id === to.id, `${key} didn't move to ${to.name}.`);
    return `Moved ${key} from ${item.status.name} to ${to.name}.`;
  });

  await step('Adds a comment that reads back, and takes it back', async () => {
    if (!provider.capabilities.has('comment')) throw new Skip('It can’t comment.');
    if (!provider.deleteComment) throw new Skip('It can’t take a comment back.');
    const text = `Strukt tracker check ${stamp}. It removes itself in a moment.`;
    await provider.comment(key, text);
    const added = (await getItem()).comments.find((c) => c.body.trim() === text);
    check(added, `The comment didn't read back on ${key}.`);
    await provider.deleteComment(key, added.id);
    check(!(await getItem()).comments.some((c) => c.id === added.id), `The comment is still on ${key}.`);
    return `Added a comment to ${key}, read it back and removed it.`;
  });

  const edits = fieldEditsOf(provider);
  await step('Changes a priority so that reading it back shows it, and clears it', async () => {
    if (!edits.includes('priority')) throw new Skip('It can’t change priorities.');
    const before = (await getItem()).priority?.level ?? null;
    undos.push({
      what: `set ${key}'s priority back to ${before ?? 'none'}`,
      run: () => provider.setPriority!(key, before),
    });
    const to = before === 'high' ? 'low' : 'high';
    await provider.setPriority!(key, to);
    check((await getItem()).priority?.level === to, `${key}'s priority didn't change to ${to}.`);
    await provider.setPriority!(key, null);
    check((await getItem()).priority === undefined, `${key}'s priority didn't clear.`);
    return `Set ${key} to ${to}, then to none.`;
  });

  await step('Renames an item so that reading it back shows the new title', async () => {
    if (!edits.includes('title')) throw new Skip('It can’t rename items.');
    const before = (await getItem()).title;
    const to = `${before} (check ${stamp})`;
    undos.push({ what: `rename ${key} back to "${before}"`, run: () => provider.setTitle!(key, before) });
    await provider.setTitle!(key, to);
    check((await getItem()).title === to, `${key} didn't take the new title.`);
    return `Renamed ${key} and read it back.`;
  });

  await step('Lists who can take an item, assigns it and refuses someone unknown', async () => {
    if (!edits.includes('assignee')) throw new Skip('It can’t change assignees.');
    const item = await getItem();
    const people = await provider.assignees!(item.container);
    check(
      people.length && people.every((u) => u.id && u.name),
      'It lists no one, or someone without an id or name.',
    );
    const me = people.find((u) => u.me);
    check(me, 'It doesn’t say which person is you.');
    const before = item.assignee?.id ?? null;
    undos.push({
      what: `give ${key} back to ${item.assignee?.name ?? 'no one'}`,
      run: () => provider.setAssignee!(key, before),
    });
    // Never someone else: a real tracker would tell them.
    await provider.setAssignee!(key, null);
    check(!(await getItem()).assignee, `${key} still has an assignee.`);
    await provider.setAssignee!(key, me.id);
    check((await getItem()).assignee?.id === me.id, `${key} isn't assigned to you.`);
    try {
      await provider.setAssignee!(key, 'nobody-with-this-id');
    } catch (e) {
      check(
        ['NOT_FOUND', 'INVALID_INPUT'].includes(codeOf(e) ?? ''),
        `Someone unknown failed with ${codeOf(e) ?? 'no code'}.`,
      );
      return `${people.length === 1 ? 'One person' : `${people.length} people`} can take it. Unassigned ${key}, gave it to you, and someone unknown was refused.`;
    }
    throw new Error('Someone unknown was assigned.');
  });

  const undone: TrackerCheckResult['undone'] = [];
  for (const u of undos.reverse()) {
    try {
      await u.run();
      undone.push({ what: u.what, ok: true });
    } catch (e) {
      undone.push({ what: u.what, ok: false, detail: messageOf(e) });
    }
  }
  return {
    provider: provider.id,
    key,
    passed: steps.every((s) => s.status !== 'failed') && undone.every((u) => u.ok),
    steps,
    undone,
  };
}
