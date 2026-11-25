/**
 * How you build (setup's first question, Settings › General): Developer, with the editor, files,
 * review and the terminal, or Vibe coder, for people who don't write code themselves. Vibe coder
 * keeps to the conversation, hides the code parts, explains terms where they show and asks the
 * AI to teach as it goes. The code complexity level applies in either mode.
 */
export const EXPERIENCE_MODES = ['developer', 'vibe'] as const;
export type ExperienceMode = (typeof EXPERIENCE_MODES)[number];

export const COMPLEXITY_LEVELS = ['simple', 'standard', 'advanced'] as const;
export type ComplexityLevel = (typeof COMPLEXITY_LEVELS)[number];

export const EXPERIENCE_LABEL: Record<ExperienceMode, string> = {
  developer: 'Developer',
  vibe: 'Vibe coder',
};

/** What each mode means, in setup and Settings. */
export const EXPERIENCE_HINT: Record<ExperienceMode, string> = {
  developer: 'The editor, files, code review and the terminal beside the AI.',
  vibe: 'You describe what you want and the AI builds it, explaining as it goes. The code parts stay out of the way.',
};

export const COMPLEXITY_LABEL: Record<ComplexityLevel, string> = {
  simple: 'Simple',
  standard: 'Standard',
  advanced: 'Advanced',
};

export const COMPLEXITY_HINT: Record<ComplexityLevel, string> = {
  simple: 'Plain code you can follow and learn from, with comments that teach.',
  standard: 'Clear code the way the project already writes it.',
  advanced: "Whatever the problem calls for, the project's idioms and patterns included.",
};

/** What the AI is told about the code it writes at each level. Standard adds nothing. */
const COMPLEXITY_INSTRUCTIONS: Record<ComplexityLevel, string> = {
  simple: [
    'Keep the code simple enough for a learner to read and follow:',
    'short functions with clear names, one idea per function, no clever tricks, few dependencies,',
    'and comments that explain why each part is there. Prefer the plain way over the shortest one.',
  ].join(' '),
  standard: '',
  advanced:
    'Use whatever the problem calls for, including advanced patterns, as long as it fits the project.',
};

/** What the AI is told when the person doesn't write code themselves. */
const VIBE_INSTRUCTIONS = [
  'The person you work with does not write code. Talk to them in plain words, without jargon.',
  'When a term is needed (repository, branch, commit, pull request), say what it means the first time.',
  'After you change something, say in two or three sentences what changed and how they can see it working.',
  'Before they share the work or open a pull request, suggest a security check of what changed,',
  'using a security review skill when one is installed, and say what it found in plain words.',
].join(' ');

/** The instructions a session adds for the person's mode and code complexity, or "". */
export function experienceInstructions(mode: ExperienceMode, complexity: ComplexityLevel): string {
  return [mode === 'vibe' ? VIBE_INSTRUCTIONS : '', COMPLEXITY_INSTRUCTIONS[complexity]]
    .filter(Boolean)
    .join('\n\n');
}

/** What the Explain button asks after a turn that changed files. */
export const EXPLAIN_REQUEST =
  'Explain what you just changed and why, in simple words: which files, what each change does, and how I can see it working.';

/** What Check security asks in a Vibe coder's space. */
export const SECURITY_CHECK_REQUEST =
  'Check what this space changed for security problems, using a security review skill if one is installed. Tell me in plain words what you found and what you would fix.';

/**
 * Words a Vibe coder may not know, explained where they show. Short, from their side.
 */
export const GLOSSARY = {
  repository: 'Where your code is kept, with its whole history. Often called a repo.',
  branch: 'A separate copy of the code to work on, so the main version stays safe until you are ready.',
  commit: 'A saved step in the code, with a note saying what changed.',
  pullRequest: 'A request to add your changes to the main version, where they can be checked first.',
  merge: 'Adding the changes from a branch into the main version.',
  space: 'One piece of work: its own copy of the code, its own AI conversation and its own preview.',
  project: 'An app or a website you work on, kept in a repository.',
  checks: 'Automatic tests that make sure the code still works before it is shared.',
} as const;
export type GlossaryTerm = keyof typeof GLOSSARY;
