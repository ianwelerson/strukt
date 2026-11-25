/**
 * Approval levels (ADR 0058): how much a space's agent does without asking. The guard
 * (@strukt/policy) maps each level to its rules. The sandbox and the guard's refusals hold at
 * every level: a level only changes what asks. Browser-safe.
 */
export const AUTONOMY_LEVELS = ['light', 'medium', 'full'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

/** New spaces and queue items get this unless the project or the app says otherwise. */
export const DEFAULT_AUTONOMY: AutonomyLevel = 'medium';

export const AUTONOMY_LABEL: Record<AutonomyLevel, string> = {
  light: 'Ask often',
  medium: 'Ask for risky',
  full: 'Don’t ask',
};

/** One line under each choice. */
export const AUTONOMY_HINT: Record<AutonomyLevel, string> = {
  light: 'Asks before installs, new branches and anything off the safe list.',
  medium: 'Runs everyday dev work. Asks before big deletes and anything outside the space.',
  full: 'Runs every command in the space without asking.',
};

/** The confirm shown before you choose Don't ask. */
export const AUTONOMY_FULL_WARNING = {
  title: 'Let the agent run without asking?',
  body: 'It runs every command in the space without asking, deletes and history rewrites included. The sandbox still keeps your secrets, Strukt’s data and other spaces out of reach. Pushes, pull requests, starting the Run and MCP tools still ask, and so do sudo, open, ssh and Docker containers.',
  action: 'Use Don’t ask',
} as const;

export const AUTONOMY_OPTIONS = AUTONOMY_LEVELS.map((value) => ({ value, label: AUTONOMY_LABEL[value] }));

export const isAutonomyLevel = (v: unknown): v is AutonomyLevel =>
  typeof v === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(v);

/**
 * What a space's agent is told about its level, so it plans around what asks. Every example
 * here is checked against the guard in @strukt/policy's levels test, so the two can't drift.
 */
export const AUTONOMY_AGENT_NOTE: Record<AutonomyLevel, string> = {
  light:
    'Your approval level in this space is Ask often. Reading, editing files in the space, git status, diff, add and commit, and the project’s own scripts (test, build, lint) run without asking. Installs, new branches, rebases and resets, other languages’ tools, script files, network requests and deleting a folder a build doesn’t make again ask the user first. Each ask waits for the user, so group the steps that need one.',
  medium:
    'Your approval level in this space is Ask for risky. Everyday dev work runs without asking: installs from the project’s package manager, tests and builds in any language, script files in the space, new branches, commits, rebases and soft resets while the branch isn’t pushed, GET requests, Docker reads and local databases. Deleting a folder a build doesn’t make again, reset --hard, clean -f, rewriting commits already pushed, requests that send data to other hosts, deploys and releases, Docker writes, gh and programs outside the space ask the user first. Prefer reversible steps.',
  full: 'Your approval level in this space is Don’t ask. Every command in the space runs without asking, deletes and history rewrites included, and nobody checks before work is lost. Prefer reversible steps and commit before risky ones. Programs that act outside the sandbox (sudo, open, ssh, kill, Docker containers, brew install) still ask the user first.',
};

/** True at every level, said after the level's note. */
export const AUTONOMY_AGENT_ALWAYS =
  'At every level, pushing, opening a pull request, starting the Run and tools from MCP servers the user added go through the user, and the sandbox keeps secrets, Strukt’s data and other spaces out of reach.';

/** The paragraph a space's working session starts with. */
export const autonomyInstructions = (level: AutonomyLevel): string =>
  `${AUTONOMY_AGENT_NOTE[level]} ${AUTONOMY_AGENT_ALWAYS}`;

/** Sent with the next message after the user changed the level mid-session. */
export const autonomyChangedNote = (level: AutonomyLevel): string =>
  `The user changed your approval level. ${AUTONOMY_AGENT_NOTE[level]}`;
