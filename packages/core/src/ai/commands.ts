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
    name: 'review',
    description: 'Review the changes on this branch',
    body: 'Review the changes on this branch against its base: correctness first, then tests, naming and anything left unfinished. List what you find by importance, with file and line, and fix nothing yet. $ARGUMENTS',
  },
  {
    name: 'rebase',
    description: 'Rebase this branch on its base',
    body: 'Fetch and rebase this branch on its base branch. Resolve conflicts keeping both sides’ intent, run the checks that cover the files involved, and tell me what conflicted. Do not push. $ARGUMENTS',
  },
  {
    name: 'test',
    description: 'Write or run tests for the change',
    hint: '<what>',
    body: 'Add or update tests for $ARGUMENTS (the change on this branch if nothing is named), run them, and fix what fails.',
  },
  {
    name: 'checks',
    description: "Run the project's checks and fix failures",
    body: "Run this project's checks (lint, types, tests) the way its scripts define them. Fix what fails, run them again, and say what you changed. $ARGUMENTS",
  },
  {
    name: 'explain',
    description: 'Explain the change for a reviewer',
    body: 'Explain the change on this branch for a reviewer who has not seen it: what it does, why, how it fits the code around it, and what to look at closely. Keep it short. $ARGUMENTS',
  },
  {
    name: 'summary',
    description: 'Summarize where the work stands',
    body: 'Summarize where this work stands: what is done, what is left, open questions and anything I need to decide. A few short lines. $ARGUMENTS',
  },
  {
    name: 'plan',
    description: 'Write a plan before changing code',
    hint: '<goal>',
    body: 'Before changing any code, write a short plan for $ARGUMENTS: the steps, the files each touches, how you will test it and what could go wrong. Wait for my go-ahead.',
  },
  {
    name: 'pr-feedback',
    description: 'Address the comments on the pull request',
    body: "Read the open comments and requested changes on this branch's pull request, address each one with a commit, and list what you changed per comment. Ask me about any you disagree with. $ARGUMENTS",
  },
  {
    name: 'verify',
    description: 'Check the change works the way it should',
    body: 'Check the change works end to end: run it, exercise the paths it touches (including edge cases and errors) and compare with what was asked. Report what you checked and what you found. $ARGUMENTS',
  },
  {
    name: 'simplify',
    description: 'Simplify the code you changed',
    body: 'Look over the code changed on this branch for duplication, dead code and anything more complicated than it needs to be. Simplify it without changing behavior, and run the tests after. $ARGUMENTS',
  },
  {
    name: 'commit',
    description: 'Commit the work in small, clear commits',
    body: "Commit the work so far in small logical commits with clear messages that follow this repo's style. Do not push. $ARGUMENTS",
  },
  {
    name: 'questions',
    description: 'List what you need answered',
    body: 'List the questions you need me to answer before carrying on, each with the options you see and the one you recommend. $ARGUMENTS',
  },
];

/** One of Strukt's own commands as the message it sends (Fast mode's hand-off uses them). */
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
