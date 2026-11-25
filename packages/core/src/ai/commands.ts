/**
 * Slash commands (D5.7). A message that starts with `/name` runs a command: the repo's (in the
 * space's `.claude/commands`), yours (Strukt's `commands` folder and your agent's), Strukt's own,
 * then the provider's. The first match wins in that order. File commands are Markdown whose
 * text becomes the message; `$ARGUMENTS` (or `$1`…`$9`) takes what you wrote after the name.
 * Provider commands go to the provider as written.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { frontMatterText, readFrontMatter } from '@strukt/shared/front-matter';

export const COMMAND_SOURCES = ['repo', 'user', 'strukt', 'provider'] as const;
export type CommandSource = (typeof COMMAND_SOURCES)[number];

export interface SlashCommand {
  name: string;
  description: string;
  source: CommandSource;
  /** Shown after the name in the menu (`<file>`), when it takes arguments. */
  hint?: string;
}

interface Defined extends SlashCommand {
  /** The message it becomes; null sends the text as written (the provider's). */
  body: string | null;
}

/** Strukt's own commands. Each one is a message in plain words. */
const STRUKT_COMMANDS: { name: string; description: string; body: string; hint?: string }[] = [
  {
    name: 'outline',
    description: 'Outline the approach before touching code',
    hint: '<goal>',
    body: 'Before touching any code, outline how you would do $ARGUMENTS: the steps in order, which files each one changes, how you will test it and the risks. Then wait until I say go.',
  },
  {
    name: 'add-tests',
    description: 'Add tests for the change and run them',
    hint: '<what>',
    body: 'Write or update tests for $ARGUMENTS (the work on this branch if nothing is named). Run them and fix anything that fails.',
  },
  {
    name: 'fix-checks',
    description: "Run the project's checks and fix what fails",
    body: 'Run the checks this project defines in its scripts (lint, types, tests). Fix each failure, run them again, and tell me what you changed. $ARGUMENTS',
  },
  {
    name: 'try-it',
    description: 'Try the change end to end',
    body: 'Try the change for real: run it, go through the paths it affects, including errors and edge cases, and compare the result with what was asked. Tell me what you tried and what happened. $ARGUMENTS',
  },
  {
    name: 'look-over',
    description: 'Look over the branch and list problems',
    body: 'Look over everything this branch changes compared with its base. Start with bugs, then missing tests, unclear names and loose ends. List each problem with its file and line, most important first, and change nothing yet. $ARGUMENTS',
  },
  {
    name: 'tidy',
    description: 'Tidy the code this branch touched',
    body: 'Go through the code this branch touched and remove repetition, unused code and anything harder to follow than it needs to be. Keep the behavior the same and run the tests afterwards. $ARGUMENTS',
  },
  {
    name: 'sync-base',
    description: 'Bring this branch up to date with its base',
    body: "Fetch the base branch and rebase this branch onto it. When something conflicts, keep what both sides meant, run the checks for the affected files, and tell me what conflicted. Don't push. $ARGUMENTS",
  },
  {
    name: 'reply-to-review',
    description: "Work through the PR's review comments",
    body: "Go through the open review comments and requested changes on this branch's pull request. Handle each one in a commit and tell me what you did for each. If you disagree with one, ask me first. $ARGUMENTS",
  },
  {
    name: 'save-work',
    description: 'Save the work as small commits',
    body: "Save the work so far as small commits that each do one thing, with messages in this repo's style. Don't push. $ARGUMENTS",
  },
  {
    name: 'walkthrough',
    description: 'Walk a reviewer through the change',
    body: "Write a short walkthrough of this branch for someone who hasn't seen it: what it changes, why, how it fits the surrounding code and where to look carefully. $ARGUMENTS",
  },
  {
    name: 'progress',
    description: 'Say where the work is at',
    body: 'In a few short lines, say where this work is at: what is finished, what remains, open questions and anything waiting on me. $ARGUMENTS',
  },
  {
    name: 'blockers',
    description: 'List what you need from me',
    body: 'List what you need from me before you can go on. For each, give the options you see and which one you would pick. $ARGUMENTS',
  },
];

/** One of Strukt's own commands as the message it sends (Fast mode's wrap-up uses them). */
export function struktCommandText(name: string, args = ''): string {
  const c = STRUKT_COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`No Strukt command ${name}`);
  return fillArguments(c.body, args);
}

/** Names a command may have: letters, digits, `-`, `_`, `.` and `:` (folders in a repo). */
const NAME = /^[A-Za-z0-9][\w.:-]{0,79}$/;
const LEAD = /^\/([A-Za-z0-9][\w.:-]{0,79})(?:\s+([\s\S]*))?$/;

/** Splits front matter (`---` YAML `---`) from a command file. */
export function parseCommandFile(text: string): { description: string; hint?: string; body: string } {
  const { data, body: rest } = readFrontMatter(text);
  const body = rest.trim();
  const description =
    frontMatterText(data.description) ??
    body
      .split('\n')[0]!
      .replace(/^#+\s*/, '')
      .slice(0, 120);
  const hint = frontMatterText(data['argument-hint']);
  return { description, ...(hint ? { hint } : {}), body };
}

/** Reads every `.md` under a folder; subfolders become `folder:name`. */
async function readFolder(root: string, source: CommandSource, depth = 0, prefix = ''): Promise<Defined[]> {
  let names: string[];
  try {
    names = (await readdir(root)).sort();
  } catch {
    return [];
  }
  const out: Defined[] = [];
  for (const entry of names) {
    if (entry.startsWith('.')) continue;
    const full = path.join(root, entry);
    const info = await stat(full).catch(() => null);
    if (!info) continue;
    if (info.isDirectory()) {
      if (depth < 2) out.push(...(await readFolder(full, source, depth + 1, `${prefix}${entry}:`)));
      continue;
    }
    if (!entry.endsWith('.md') || info.size > 64 * 1024) continue;
    const name = `${prefix}${entry.slice(0, -3)}`;
    if (!NAME.test(name)) continue;
    const text = await readFile(full, 'utf8').catch(() => null);
    if (text === null) continue;
    const parsed = parseCommandFile(text);
    if (!parsed.body) continue;
    out.push({ name, source, ...parsed });
  }
  return out;
}

/** Puts the arguments into a command's text. */
export function fillArguments(body: string, args: string): string {
  const words = args.split(/\s+/).filter(Boolean);
  let used = false;
  let text = body.replace(/\$ARGUMENTS\b/g, () => {
    used = true;
    return args;
  });
  text = text.replace(/\$([1-9])\b/g, (_m, i: string) => {
    used = true;
    return words[Number(i) - 1] ?? '';
  });
  text = text.replace(/[ \t]+$/gm, '').trim();
  return used || !args ? text : `${text}\n\n${args}`;
}

export interface CommandsOptions {
  /** Your command folders, in order (Strukt's own first). */
  userDirs?: readonly string[];
}

export function createCommands(options: CommandsOptions = {}) {
  const userDirs = options.userDirs ?? [];

  async function all(worktree: string | null, providerCommands: readonly string[]): Promise<Defined[]> {
    const repo = worktree ? await readFolder(path.join(worktree, '.claude', 'commands'), 'repo') : [];
    const user: Defined[] = [];
    for (const dir of userDirs) user.push(...(await readFolder(dir, 'user')));
    const strukt: Defined[] = STRUKT_COMMANDS.map((c) => ({ ...c, source: 'strukt' }));
    const provider: Defined[] = providerCommands
      .filter((n) => NAME.test(n))
      .map((name) => ({ name, source: 'provider', description: 'The agent’s own command', body: null }));
    // First match wins: the repo's, yours, Strukt's, then the provider's.
    const seen = new Set<string>();
    const out: Defined[] = [];
    for (const c of [...repo, ...user, ...strukt, ...provider]) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      out.push(c);
    }
    return out;
  }

  return {
    /** Every command a space can use, the winner of each name only. */
    async list(worktree: string | null, providerCommands: readonly string[] = []): Promise<SlashCommand[]> {
      return (await all(worktree, providerCommands)).map(({ body: _body, ...c }) => c);
    },

    /**
     * Turns a message that starts with a command into what is sent. Messages that don't start
     * with a known command are sent as written.
     */
    async expand(
      text: string,
      worktree: string | null,
      providerCommands: readonly string[] = [],
    ): Promise<{ text: string; command?: { name: string; source: CommandSource } }> {
      const m = LEAD.exec(text.trim());
      if (!m) return { text };
      const name = m[1]!;
      const args = (m[2] ?? '').trim();
      const found = (await all(worktree, providerCommands)).find((c) => c.name === name);
      if (!found) return { text };
      const command = { name, source: found.source };
      if (found.body === null) return { text: text.trim(), command };
      return { text: fillArguments(found.body, args), command };
    },
  };
}
export type CommandsService = ReturnType<typeof createCommands>;
