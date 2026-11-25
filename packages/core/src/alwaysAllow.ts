/**
 * Always allow (R3-99c): commands and MCP tools you allowed for good in one project, from an
 * approval card's "Always allow". They skip the card from then on, in every space of that
 * project, and never skip a refusal rule. Kept at the app level of Strukt's settings
 * (`policy.alwaysAllow`), which agents can't reach and a repo's `.strukt/` can't set.
 */
import { z } from 'zod';
import type { SettingsService } from './settings';

/** Home's own list, beside the projects'. */
export const HOME_SCOPE = 'home';

export const AlwaysAllowListInput = z.object({ projectId: z.string().min(1).max(64) }).strict();
export const AlwaysAllowRemoveInput = z
  .object({ projectId: z.string().min(1).max(64), rule: z.string().min(1).max(300) })
  .strict();

/** Most rules kept per project; the oldest go first past it. */
const MAX_RULES = 200;

export function createAlwaysAllow(settings: Pick<SettingsService, 'get' | 'set'>) {
  const all = () => settings.get()['policy.alwaysAllow'];
  const save = (projectId: string, rules: string[]) => {
    const next = { ...all() };
    if (rules.length) next[projectId] = rules;
    else delete next[projectId];
    settings.set({ key: 'policy.alwaysAllow', value: next });
  };
  return {
    /** The rules of one project (or Home), oldest first. */
    list(input: z.input<typeof AlwaysAllowListInput>): string[] {
      return [...(all()[AlwaysAllowListInput.parse(input).projectId] ?? [])];
    },
    /** Adds a rule from an approval card you answered with Always allow. */
    add(projectId: string, rule: string): string[] {
      const { projectId: id } = AlwaysAllowListInput.parse({ projectId });
      const r = rule.trim();
      if (!r) return this.list({ projectId: id });
      const rules = (all()[id] ?? []).filter((x) => x !== r);
      rules.push(r);
      save(id, rules.slice(-MAX_RULES));
      return rules.slice(-MAX_RULES);
    },
    /** Removes one rule: that command asks again. */
    remove(input: z.input<typeof AlwaysAllowRemoveInput>): string[] {
      const { projectId, rule } = AlwaysAllowRemoveInput.parse(input);
      const rules = (all()[projectId] ?? []).filter((x) => x !== rule);
      save(projectId, rules);
      return rules;
    },
  };
}
export type AlwaysAllowService = ReturnType<typeof createAlwaysAllow>;
