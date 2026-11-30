/**
 * Features people can turn off (plan: "Features you choose", D2.9). Spaces, the editor and
 * Settings are always on. Everything that shows or runs a feature checks this registry.
 */
export const FEATURES = [
  {
    id: 'home',
    label: 'Home',
    description: 'The long-running chat that knows every project and space.',
    default: true,
  },
  {
    id: 'work',
    label: 'Work and queue',
    description: 'Your queue: briefs you write and items from connected trackers.',
    default: true,
  },
  {
    id: 'reviews',
    label: 'Code Review',
    description: 'Pull requests waiting for you, with AI findings.',
    default: true,
  },
  {
    id: 'activity',
    label: 'Activity',
    description: 'Live flow, memory timeline, processes and usage.',
    default: true,
  },
  { id: 'skills', label: 'Skills', description: 'Find and install skills per project.', default: true },
  {
    id: 'time',
    label: 'Time sheet',
    description: 'Hours per day and project, counted while you are at the Mac.',
    default: false,
  },
  {
    id: 'travel',
    label: 'Travel mode',
    description: 'Low-bandwidth behavior on hotspots and planes.',
    default: false,
  },
  {
    id: 'today',
    label: 'Today',
    description: 'Your day as a plan: the brief, free time around meetings, meeting prep and a standup.',
    default: false,
  },
  {
    id: 'people',
    label: 'People',
    description: 'Mentions and messages in the Inbox, with replies that wait in the Outbox.',
    default: false,
  },
] as const;

export type FeatureId = (typeof FEATURES)[number]['id'];
export type FeatureState = Record<FeatureId, boolean>;

export const DEFAULT_FEATURES = Object.fromEntries(FEATURES.map((f) => [f.id, f.default])) as FeatureState;

export const isFeatureOn = (state: Partial<FeatureState>, id: FeatureId): boolean =>
  state[id] ?? DEFAULT_FEATURES[id];
