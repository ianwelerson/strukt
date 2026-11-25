/**
 * What the download buttons offer. They link the downloads Worker's `/latest` address, which
 * always redirects to the newest DMG for the Mac type, so a release never needs a site change.
 * They read "Coming soon" until downloads open (DOWNLOADS_OPEN) and the Worker lists a release
 * (`/latest.json`): the page checks when it is built and again in the browser.
 */
export const DOWNLOADS = 'https://downloads.strukt.app';

/**
 * Whether the site offers downloads at all. Off until the owner opens them: the buttons read
 * "Coming soon" and nothing asks the Worker, whatever releases are on R2.
 */
export const DOWNLOADS_OPEN = false;

export const downloads = {
  /** The oldest macOS the app runs on (LSMinimumSystemVersion in the packaged app). */
  minMacos: '13',
};

export type Arch = 'arm64' | 'x64';

/** The newest build for this Mac type, stable when there is one, else alpha. */
export const latestUrl = (arch: Arch): string => `${DOWNLOADS}/latest?mac=${arch}`;

/**
 * The site's own download address for a Mac type. It is a page that sends you on to `latestUrl`,
 * so the site's analytics see a download as a page view. The Worker's counts stay the real
 * numbers. This one is only a second look.
 */
export const downloadPath = (arch: Arch): string => `/download/${arch}/`;

export const archName: Record<Arch, string> = { arm64: 'Apple silicon', x64: 'Intel' };

/** Whether `/latest.json` lists at least one release on any channel. */
export function hasRelease(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false;
  return Object.values(body).some(
    (c) => typeof c === 'object' && c !== null && typeof (c as { version?: unknown }).version === 'string',
  );
}

/** Asks the Worker whether a release is out. Closed downloads, or any failure, read as not yet. */
export async function releaseIsOut(
  fetcher: typeof fetch = fetch,
  timeoutMs = 5000,
  open: boolean = DOWNLOADS_OPEN,
): Promise<boolean> {
  if (!open) return false;
  try {
    const res = await fetcher(`${DOWNLOADS}/latest.json`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok && hasRelease(await res.json());
  } catch {
    return false;
  }
}
