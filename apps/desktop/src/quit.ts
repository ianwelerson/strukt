import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';

/** System Settings' Privacy panes setup links to. */
export const PRIVACY_PANES = {
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
  calendars: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars',
} as const;

/** How long quitting waits for the engine to say whether work is running. */
export const ACTIVE_WORK_WAIT_MS = 2_000;

/** The quit question's buttons, in the order the dialog shows them. */
export const QUIT_BUTTONS = ['Keep working', 'Pause everything', 'Cancel'] as const;

export interface QuitDeps {
  /**
   * Whether work is running in the engine: spaces setting up or working, running turns, queued
   * starts. Spaces only waiting for you (idle, in review, paused) don't count.
   */
  runningWork(): Promise<boolean>;
  /** Pauses the queue and interrupts running turns. */
  pauseEverything(): Promise<void>;
  show(options: MessageBoxOptions): Promise<MessageBoxReturnValue>;
}

/**
 * Asks what happens to running work when you quit (D17.5). Nothing running (spaces only waiting
 * for you count as nothing): quit at once.
 * Keep working: the app closes and the engine carries on. Pause everything: the queue pauses and
 * running turns stop before the app closes. Cancel: nothing happens. Resolves true to quit.
 */
export async function askBeforeQuit(deps: QuitDeps, waitMs = ACTIVE_WORK_WAIT_MS): Promise<boolean> {
  // An engine that doesn't answer (stopped, or stuck) never holds up quitting: no answer in
  // time counts as nothing running, and the engine keeps whatever it was doing.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const busy = await Promise.race([
    deps.runningWork().catch(() => false),
    new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), waitMs))),
  ]).finally(() => clearTimeout(timer));
  if (!busy) return true;
  const { response } = await deps.show({
    type: 'question',
    message: 'Work is still running',
    detail:
      'Keep working closes the app and the engine carries on in the background. Pause everything stops running turns and the queue until you resume.',
    buttons: [...QUIT_BUTTONS],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  const choice = QUIT_BUTTONS[response] ?? 'Cancel';
  if (choice === 'Cancel') return false;
  if (choice === 'Pause everything') await deps.pauseEverything().catch(() => undefined);
  return true;
}
