/**
 * Setup cards on Today (ADR 0076): what Today needs that isn't set up yet, or stopped working,
 * each with one step to fix it and a way to hide it. Hidden cards are kept in the settings
 * (`today.hiddenCards`) and come back from Settings › Today. Products add the button: each host
 * has its own way to connect.
 */

export type SetupCardId = 'calendar' | 'calendar_error' | 'mentions' | 'github';

export interface SetupCard {
  id: SetupCardId;
  title: string;
  body: string;
}

export const SETUP_CARD_LABELS: Record<SetupCardId, string> = {
  calendar: 'Connect a calendar',
  calendar_error: 'Calendar not syncing',
  mentions: 'Mentions',
  github: 'GitHub sign-in',
};

export interface SetupInputs {
  /** Calendars turned on. */
  calendars: number;
  /** Why the calendar didn't sync last time, when it didn't. */
  calendarError?: string | undefined;
  /** Mentions: undefined where the product has none. */
  mentions?: 'off' | 'on' | undefined;
  /** Why GitHub can't be read, where the host runs `gh` itself. */
  github?: string | undefined;
  hidden: readonly string[];
}

export function setupCards(input: SetupInputs): SetupCard[] {
  const cards: SetupCard[] = [];
  if (!input.calendars)
    cards.push({
      id: 'calendar',
      title: 'Connect your calendar',
      body: 'Today plans your free time around your meetings and gets agents going before long ones.',
    });
  else if (input.calendarError)
    cards.push({
      id: 'calendar_error',
      title: 'Your calendar isn’t syncing',
      body: `${input.calendarError.replace(/\.?$/, '.')} Today shows what it read last.`,
    });
  if (input.mentions === 'off')
    cards.push({
      id: 'mentions',
      title: 'See who mentions you',
      body: 'Mentions collects messages that need your answer, with a draft reply waiting in the Outbox.',
    });
  if (input.github)
    cards.push({
      id: 'github',
      title: 'Sign in to GitHub',
      body: `${input.github.replace(/\.?$/, '.')} Review requests and failing checks show once it can read GitHub.`,
    });
  const hidden = new Set(input.hidden);
  return cards.filter((c) => !hidden.has(c.id));
}

const NAMES: [RegExp, string][] = [
  [/(^|\.)google\.com$/, 'Google Calendar'],
  [/(^|\.)icloud\.com$/, 'iCloud Calendar'],
  [/(^|\.)(outlook\.office365\.com|outlook\.live\.com|office\.com)$/, 'Outlook'],
  [/(^|\.)fastmail\.com$/, 'Fastmail'],
  [/(^|\.)proton\.me$/, 'Proton Calendar'],
];

/** A calendar as people know it: "Google Calendar", "the calendars on this Mac", else its host. */
export function calendarName(kind: string, host: string | null | undefined, name?: string): string {
  if (kind === 'eventkit') return 'the calendars on this Mac';
  const h = host?.toLowerCase();
  const hit = h ? NAMES.find(([re]) => re.test(h)) : undefined;
  return hit?.[1] ?? name ?? h ?? 'your calendar';
}
