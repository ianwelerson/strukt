/**
 * Looking at a preview (D14.1): does it answer, and which commit does it serve? The commit
 * comes from a header the project names (many preview hosts send one), when it has one.
 */
import type { PreviewSeen } from '@strukt/shared';

export interface ProbeOptions {
  /** A response header that carries the commit, such as `x-commit-sha`. */
  commitHeader?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** One look at a preview URL. Answers 2xx or 3xx count as ready; 404 as not deployed yet. */
export async function probePreview(url: string, opts: ProbeOptions = {}): Promise<PreviewSeen> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15_000);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      ...(opts.headers ? { headers: opts.headers } : {}),
    });
    await res.body?.cancel().catch(() => {});
    const header = opts.commitHeader?.trim().toLowerCase();
    const sha = header ? (res.headers.get(header)?.trim() ?? null) : null;
    if (res.status === 404 || res.status === 410) return { url, state: 'missing', source: 'the preview URL' };
    if (res.status >= 500) return { url, state: 'building', source: 'the preview URL' };
    if (res.status >= 400) return { url, state: 'failed', source: 'the preview URL' };
    return {
      url,
      state: 'ready',
      ...(sha ? { sha, source: `the ${header} header` } : { source: 'the preview URL' }),
    };
  } catch {
    return { url, state: 'missing', source: 'the preview URL' };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}
