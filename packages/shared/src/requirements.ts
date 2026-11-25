/**
 * The programs Strukt and the tools it runs need: one list that setup's Requirements, `strukt
 * doctor` and the MCP servers' missing-program message all read, so they say the same thing.
 */

export interface ProgramRequirement {
  /** The requirement's id in setup and doctor. */
  id: string;
  /** The command itself, as a server or Strukt runs it. */
  program: string;
  /** Other commands that come with the same tool (`uv` with `uvx`). */
  aliases?: readonly string[];
  label: string;
  /** The tool you install to get it, when that has another name ("uv" for uvx). */
  comesWith?: string;
  /** What it's for, from your side. */
  why: string;
  /** What to do when it's missing. */
  install: string;
  /** Setup can't continue without it. */
  required: boolean;
  /** Setup and doctor look for it. The rest only name their tool when a server can't find them. */
  checked: boolean;
}

export const PROGRAMS: readonly ProgramRequirement[] = [
  {
    id: 'git',
    program: 'git',
    label: 'git',
    why: 'Spaces are git worktrees.',
    install: 'Run xcode-select --install in a terminal.',
    required: true,
    checked: true,
  },
  {
    id: 'xcode',
    program: 'xcode-select',
    label: 'Xcode Command Line Tools',
    why: 'They bring git and the build tools.',
    install: 'Run xcode-select --install in a terminal.',
    required: false,
    checked: true,
  },
  {
    id: 'node',
    program: 'node',
    comesWith: 'Node.js',
    label: 'Node',
    why: "Runs Strukt's engine.",
    install: 'Install Node.js from nodejs.org or with Homebrew.',
    required: false,
    checked: true,
  },
  {
    id: 'gh',
    program: 'gh',
    label: 'GitHub CLI',
    why: 'Strukt can reuse its login for GitHub.',
    install: 'Run brew install gh in a terminal.',
    required: false,
    checked: true,
  },
  {
    id: 'npx',
    program: 'npx',
    comesWith: 'Node.js',
    label: 'npx',
    why: 'Many MCP servers run with it.',
    install: 'Install Node.js from nodejs.org or with Homebrew.',
    required: false,
    checked: true,
  },
  {
    id: 'uvx',
    program: 'uvx',
    aliases: ['uv'],
    comesWith: 'uv',
    label: 'uvx',
    why: 'Python MCP servers run with it.',
    install: 'Run brew install uv in a terminal.',
    required: false,
    checked: true,
  },
  {
    id: 'docker',
    program: 'docker',
    comesWith: 'Docker',
    label: 'Docker',
    why: 'Some MCP servers run in a container.',
    install: 'Install Docker Desktop, then open it once.',
    required: false,
    checked: true,
  },
  {
    id: 'bun',
    program: 'bunx',
    aliases: ['bun'],
    comesWith: 'Bun',
    label: 'Bun',
    why: 'Some MCP servers run with it.',
    install: 'Install Bun from bun.sh.',
    required: false,
    checked: false,
  },
  {
    id: 'deno',
    program: 'deno',
    comesWith: 'Deno',
    label: 'Deno',
    why: 'Some MCP servers run with it.',
    install: 'Install Deno from deno.com.',
    required: false,
    checked: false,
  },
];

/** The programs setup and doctor look for, in the order they show. */
export const CHECKED_PROGRAMS = PROGRAMS.filter((p) => p.checked);

/** The requirement a command belongs to (by its file name: `/usr/local/bin/npx` is npx). */
export function programFor(command: string): ProgramRequirement | undefined {
  const name = command.split('/').pop() ?? command;
  return PROGRAMS.find((p) => p.program === name || p.aliases?.includes(name));
}

/** Why a program didn't start: it isn't here, and what to install for it. `then` is what's next. */
export function missingProgramText(command: string, then: string): string {
  const name = command.split('/').pop() ?? command;
  const req = programFor(command);
  if (!req) return `${name} isn't installed on this Mac. Install it, then ${then}.`;
  if (!req.comesWith)
    return `${name} isn't installed on this Mac. ${req.install.replace(/\.$/, '')}, then ${then}.`;
  return `${name} isn't installed on this Mac. It comes with ${req.comesWith}. Install ${req.comesWith}, then ${then}.`;
}
