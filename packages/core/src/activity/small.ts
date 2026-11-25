import {
  costOf,
  trackCall,
  type CallPurpose,
  type CallRecorder,
  type SmallModelProvider,
  type SmallModelRequest,
  type SmallModelResult,
} from '@strukt/providers';
import { isCallStopped, isInterrupted } from '@strukt/shared';

/**
 * One of Strukt's own small-model calls (handovers, summaries, titles), recorded for Activity
 * with its tokens, estimated cost and any rate-limit reading the provider returned.
 */
export async function completeTracked(
  small: SmallModelProvider,
  request: SmallModelRequest,
  calls: CallRecorder | undefined,
  meta: { name: string; spaceId?: string | null; purpose?: CallPurpose; projectId?: string | null },
): Promise<SmallModelResult> {
  try {
    return await completeOnce(small, request, calls, meta);
  } catch (error) {
    // A text generator that fails hands the call to Claude's small model while Claude is there
    // (D24.3). Activity shows both: the failed call, and the one named for what happened.
    // Stopped or cut calls aren't failures, and go nowhere else.
    const fallback = small.fallback?.();
    if (!fallback || fallback.id === small.id || isInterrupted(error) || isCallStopped(error)) throw error;
    try {
      return await completeOnce(fallback, request, calls, {
        ...meta,
        name: `${meta.name}, after ${small.displayName} failed`,
      });
    } catch {
      // The generator's own error says what you chose and what to fix.
      throw error;
    }
  }
}

function completeOnce(
  small: SmallModelProvider,
  request: SmallModelRequest,
  calls: CallRecorder | undefined,
  meta: { name: string; spaceId?: string | null; purpose?: CallPurpose; projectId?: string | null },
): Promise<SmallModelResult> {
  return trackCall(
    calls,
    {
      kind: 'model',
      service: small.service ?? small.id,
      name: meta.name,
      purpose: meta.purpose ?? 'strukt',
      spaceId: meta.spaceId ?? null,
      ...(meta.projectId ? { projectId: meta.projectId } : {}),
      model: small.model,
    },
    async () => {
      const result = await small.complete(request);
      if (result.rateLimit) calls?.rateLimit?.({ ...result.rateLimit, at: Date.now() });
      return result;
    },
    (r) => {
      const usage = { [r.model]: r.usage };
      return { usage, costUsd: small.price ? costOf(usage, { [r.model]: small.price }) : 0 };
    },
  );
}

/**
 * The small model with every call recorded for Activity, for code that takes a provider and
 * calls it itself (repo settings, tracker mapping). Undefined stays undefined.
 */
export function trackedSmall(
  small: SmallModelProvider | undefined,
  calls: CallRecorder | undefined,
  meta: { name: string; spaceId?: string | null; purpose?: CallPurpose; projectId?: string | null },
): SmallModelProvider | undefined {
  if (!small || !calls) return small;
  return new Proxy(small, {
    get(target, key) {
      if (key === 'complete')
        return (request: SmallModelRequest) => completeTracked(target, request, calls, meta);
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
