import { useCallback, useEffect, useState } from 'react';
import { useWorkspace } from './workspace';

/** A space whose git hooks won't run: the folder it is missing, and whether Set up hooks can copy it. */
export interface SpaceHooks {
  spaceId: string;
  missing: string | null;
  canFix: boolean;
}

const bridgeOf = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const live = () => Boolean(bridgeOf()) && useWorkspace.getState().source === 'engine';

/** "Git hooks won't run in this space: .husky/_ is missing" */
export const hooksMissingText = (missing: string) =>
  `Git hooks won't run in this space: ${missing} is missing`;

/** Copies the missing hooks folder from the main checkout. Throws with the engine's reason. */
export async function fixSpaceHooks(spaceId: string): Promise<SpaceHooks | null> {
  if (!live()) return null;
  return bridgeOf()!.write<SpaceHooks>('spaces.fixHooks', { spaceId });
}

/** Reads a query once and again on `reload`. Offline (sample data) it stays at `empty`. */
function useEngineQuery<T>(path: 'spaces.hooks' | 'spaces.hooksProblems', input: unknown, empty: T) {
  const [value, setValue] = useState<T>(empty);
  const [tick, setTick] = useState(0);
  const key = JSON.stringify(input ?? null);
  useEffect(() => {
    if (!live()) return;
    let current = true;
    bridgeOf()!
      .query<T>(path, input)
      .then(
        (v) => current && setValue(v),
        () => current && setValue(empty),
      );
    return () => {
      current = false;
    };
    // `input` and `empty` are read through `key` and stay the same between renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, key, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { value: live() ? value : empty, reload };
}

/** Whether a space's git hooks run, read when the space opens. Sample data: they always do. */
export function useSpaceHooks(spaceId: string): { hooks: SpaceHooks | null; reload: () => void } {
  const { value, reload } = useEngineQuery<SpaceHooks | null>('spaces.hooks', { spaceId }, null);
  return { hooks: value?.spaceId === spaceId ? value : null, reload };
}

const NONE: SpaceHooks[] = [];

/** Every open space whose git hooks won't run, for Setup and health. */
export function useHooksProblems(): { problems: SpaceHooks[]; reload: () => void } {
  const { value, reload } = useEngineQuery<SpaceHooks[]>('spaces.hooksProblems', undefined, NONE);
  return { problems: value, reload };
}
