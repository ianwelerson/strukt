/**
 * The Linear check: sign in, read your assigned issues, your teams and one issue's statuses,
 * priority, project and comments, make a space for it, move it to another status and back, and
 * add a comment and take it back. The writes need an issue set aside for checks
 * (STRUKT_CHECK_LINEAR_ISSUE); without one, no issue is touched.
 */
import { createLinearProvider } from '@strukt/provider-linear';
import {
  SECRET_NAMES,
  type SecretSource,
  type TrackerProvider,
  type TrackerStatus,
  type WorkItemDetail,
} from '@strukt/providers';
import { randomBytes } from 'node:crypto';
import { makeSpace, scratchRepo, workFolder } from './space';
import type { ServiceCheck } from './run';

export interface LinearCheckOptions {
  secrets: SecretSource;
  /** The key of an issue set aside for checks (`HBR-99`). Without it, nothing is moved. */
  issue?: string;
  /** The tracker to check. Default: the real Linear provider. */
  provider?: TrackerProvider;
}

/** Where to move an issue for the check: a started status, or a to-do one when it is started already. */
export function moveTarget(current: TrackerStatus, statuses: readonly TrackerStatus[]): TrackerStatus | null {
  const others = statuses.filter((s) => s.id !== current.id);
  const want = current.type === 'started' ? ['todo', 'backlog'] : ['started', 'todo'];
  for (const type of want) {
    const found = others.find((s) => s.type === type);
    if (found) return found;
  }
  return others.find((s) => s.type !== 'done' && s.type !== 'canceled') ?? null;
}

export function linearCheck(options: LinearCheckOptions): ServiceCheck {
  const linear = options.provider ?? createLinearProvider({ secrets: options.secrets });
  const key = options.issue?.trim() || undefined;
  let folder: Awaited<ReturnType<typeof workFolder>> | undefined;
  let item: WorkItemDetail | undefined;
  let statuses: TrackerStatus[] = [];

  return {
    id: 'linear',
    name: 'Linear',
    async ready() {
      if (key && !linear.parseKey(key))
        return `STRUKT_CHECK_LINEAR_ISSUE should be an issue key like HBR-99.`;
      return (await options.secrets.get(SECRET_NAMES.linearApiKey))
        ? null
        : 'no Linear API key in LINEAR_API_KEY or the Keychain.';
    },
    steps: [
      {
        name: 'Connect',
        async run() {
          return `Signed in as ${(await linear.whoami()).name}.`;
        },
      },
      {
        name: 'Read data',
        async run() {
          const assigned = await linear.listAssigned();
          const teams = linear.containers ? (await linear.containers()).length : null;
          const pick = key ?? assigned[0]?.ref.key;
          if (!pick) return `No issues assigned.`;
          item = await linear.getItem(pick);
          statuses = await linear.statuses(item.container);
          const prioritized = assigned.filter((i) => i.priority).length;
          return (
            [
              `${assigned.length} assigned, ${prioritized} with a priority`,
              ...(teams === null ? [] : [`${teams} teams`]),
              `${pick} has ${statuses.length} statuses, priority ${item.priority?.name ?? 'none'}, project ${item.project?.name ?? 'none'}, ${item.comments.length} comments`,
            ].join('. ') + '.'
          );
        },
      },
      {
        name: 'Make a space',
        async run() {
          folder = await workFolder();
          const repo = await scratchRepo(folder.dir, '# Release check\n');
          const space = await makeSpace(
            repo,
            folder.dir,
            `${(item?.ref.key ?? 'linear').toLowerCase()}-check`,
          );
          return `Branch ${space.branch}.`;
        },
      },
      {
        name: 'Move an issue',
        writes: true,
        skip: () => (key ? null : 'STRUKT_CHECK_LINEAR_ISSUE is not set.'),
        async run(ctx) {
          const from = item!.status;
          const to = moveTarget(from, statuses);
          if (!to) throw new Error(`${key} has no other open status to move to.`);
          await linear.setStatus(key!, to.id);
          ctx.onUndo(`move ${key} back to ${from.name}`, async () => {
            await linear.setStatus(key!, from.id);
            const back = await linear.getItem(key!);
            if (back.status.id !== from.id) throw new Error(`${key} is still in ${back.status.name}.`);
          });
          const moved = await linear.getItem(key!);
          if (moved.status.id !== to.id) throw new Error(`${key} didn’t move to ${to.name}.`);
          return `Moved ${key} from ${from.name} to ${to.name}.`;
        },
      },
      {
        name: 'Comment on an issue',
        writes: true,
        skip: () => (key ? null : 'STRUKT_CHECK_LINEAR_ISSUE is not set.'),
        async run(ctx) {
          if (!linear.deleteComment) throw new Error(`${linear.displayName} can’t take a comment back.`);
          const text = `Strukt release check ${randomBytes(3).toString('hex')}. It removes itself in a moment.`;
          await linear.comment(key!, text);
          const added = (await linear.getItem(key!)).comments.find((c) => c.body.trim() === text);
          if (!added) throw new Error(`The comment didn’t read back on ${key}.`);
          ctx.onUndo(`remove the check's comment from ${key}`, async () => {
            await linear.deleteComment!(key!, added.id);
            const left = (await linear.getItem(key!)).comments.some((c) => c.id === added.id);
            if (left) throw new Error(`The comment is still on ${key}.`);
          });
          return `Added a comment to ${key} and read it back.`;
        },
      },
    ],
    async dispose() {
      await folder?.remove();
    },
  };
}
