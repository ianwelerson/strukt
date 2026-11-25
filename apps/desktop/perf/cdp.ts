/**
 * Opening a CDP session for a soak sample. A frame that runs in its parent's process (it is
 * loading, or shares the window's site for a moment) has no session of its own, and Playwright
 * throws. That isn't the app failing: the frame is skipped in this sample and measured in the
 * next one. Its parent's session would measure the window, not the frame.
 */
const SHARED_SESSION = /does not have a separate CDP session/;

/** Whether `error` says the frame is part of its parent's CDP session. */
export function sharesParentSession(error: unknown): boolean {
  return SHARED_SESSION.test(error instanceof Error ? error.message : String(error));
}

/** Opens a session, or `null` when the frame has none of its own. Other errors still throw. */
export async function sessionOrSkip<T>(open: () => Promise<T>): Promise<T | null> {
  try {
    return await open();
  } catch (error) {
    if (sharesParentSession(error)) return null;
    throw error;
  }
}
