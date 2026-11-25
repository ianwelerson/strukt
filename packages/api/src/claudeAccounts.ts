/** Other Claude accounts (D22.3), for Settings › Connections › Claude accounts and the CLI. */
import {
  AddClaudeAccountInput,
  ClaudeAccountInput,
  SaveClaudeAccountKeyInput,
  type ClaudeAccounts,
} from '@strukt/core';
import { StruktError } from '@strukt/shared';
import { procedure, router, type ApiContext } from './trpc';

const accounts = (ctx: ApiContext): ClaudeAccounts => {
  if (!ctx.core.claudeAccounts) throw new StruktError('UNAVAILABLE', 'Claude accounts need the Keychain.');
  return ctx.core.claudeAccounts;
};

export const claudeAccountsRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'List Claude accounts',
      description:
        'Lists the Claude accounts you added besides the main one, how each signs in and whether it is connected. Never shows a key or token.',
      ui: 'settings/connections',
      cli: 'claude-accounts list',
    })
    .query(({ ctx }) => (ctx.core.claudeAccounts ? ctx.core.claudeAccounts.list() : [])),
  add: procedure
    .meta({
      tier: 'never',
      title: 'Add a Claude account',
      description:
        'Adds another Claude account with a name and how it signs in: its own API key, or a Claude plan through Connect Claude. It gets its own folder and Keychain entries.',
      ui: 'settings/connections',
      cli: 'claude-accounts add',
    })
    .input(AddClaudeAccountInput)
    .mutation(({ ctx, input }) => accounts(ctx).add(input)),
  saveKey: procedure
    .meta({
      tier: 'never',
      title: "Save a Claude account's API key",
      description:
        "Checks the account's Anthropic API key with Anthropic and saves it in the macOS Keychain.",
      ui: 'settings/connections',
      cli: 'claude-accounts save-key',
    })
    .input(SaveClaudeAccountKeyInput)
    .mutation(({ ctx, input }) => accounts(ctx).saveKey(input)),
  remove: procedure
    .meta({
      tier: 'never',
      title: 'Remove a Claude account',
      description:
        'Removes a Claude account, its key or token from the Keychain and its folder with its sessions. Chapters on it start over on the default provider.',
      ui: 'settings/connections',
      cli: 'claude-accounts remove',
    })
    .input(ClaudeAccountInput)
    .mutation(({ ctx, input }) => accounts(ctx).remove(input)),
});
