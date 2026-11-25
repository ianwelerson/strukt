import {
  FindSkillsInput,
  HideSuggestionInput,
  InstallSkillInput,
  PreviewSkillInput,
  RemoveSkillInput,
  ScopeInput,
  SuggestionsInput,
  type SkillsService,
} from '@strukt/skills';
import { StruktError } from '@strukt/shared';
import { procedure, router, type ApiContext } from './trpc';

const skillsOf = (ctx: ApiContext): SkillsService => {
  if (!ctx.skills)
    throw new StruktError('UNAVAILABLE', 'Skills are managed by the engine, and there is none here.');
  return ctx.skills;
};

/** Skills: find, preview before install, install by scope, updates and suggestions. */
export const skillsRouter = router({
  find: procedure
    .meta({
      tier: 'read',
      title: 'Find skills',
      description: 'Searches the Skills directory, ranked for a project’s stack when you give one.',
      ui: 'skills',
      cli: 'skills find',
    })
    .input(FindSkillsInput)
    .query(({ ctx, input }) => skillsOf(ctx).find(input)),
  preview: procedure
    .meta({
      tier: 'read',
      title: 'Preview a skill',
      description: 'Shows a skill’s SKILL.md and files before you install it.',
      ui: 'skills',
      cli: 'skills preview',
    })
    .input(PreviewSkillInput)
    .query(({ ctx, input }) => skillsOf(ctx).preview(input)),
  installed: procedure
    .meta({
      tier: 'read',
      title: 'List installed skills',
      description: 'Lists installed skills by scope: global, then each repo, local ones marked.',
      ui: 'skills',
      cli: 'skills installed',
    })
    .query(({ ctx }) => (ctx.skills ? ctx.skills.installed() : [])),
  install: procedure
    .meta({
      tier: 'confirm',
      title: 'Install a skill',
      description:
        'Installs a skill you previewed into a repo (its .claude/skills and skills-lock.json) or globally.',
      ui: 'skills',
      cli: 'skills install',
    })
    .input(InstallSkillInput)
    .mutation(({ ctx, input }) => skillsOf(ctx).install(input)),
  remove: procedure
    .meta({
      tier: 'confirm',
      title: 'Remove a skill',
      description: 'Removes an installed skill from a repo or from your global skills.',
      ui: 'skills',
      cli: 'skills remove',
    })
    .input(RemoveSkillInput)
    .mutation(({ ctx, input }) => skillsOf(ctx).remove(input)),
  updates: procedure
    .meta({
      tier: 'read',
      title: 'Check skill updates',
      description: 'Lists installed skills that have an update, by scope.',
      ui: 'skills',
      cli: 'skills updates',
    })
    .query(({ ctx }) => (ctx.skills ? ctx.skills.updates() : [])),
  update: procedure
    .meta({
      tier: 'confirm',
      title: 'Update skills',
      description: 'Updates the installed skills of one scope to their latest versions.',
      ui: 'skills',
      cli: 'skills update',
    })
    .input(ScopeInput)
    .mutation(({ ctx, input }) => skillsOf(ctx).update(input)),
  suggestions: procedure
    .meta({
      tier: 'read',
      title: 'Recommend skill searches',
      description: 'Recommends skill searches from what your repos use.',
      ui: 'skills',
      cli: 'skills suggestions',
    })
    .input(SuggestionsInput)
    .query(({ ctx, input }) => (ctx.skills ? ctx.skills.suggestions(input) : [])),
  hideSuggestion: procedure
    .meta({
      tier: 'confirm',
      title: 'Hide a skill recommendation',
      description: 'Hides one skill recommendation in Skills for one project, or shows it there again.',
      ui: 'skills',
      cli: 'skills hide-suggestion',
    })
    .input(HideSuggestionInput)
    .mutation(({ ctx, input }) => skillsOf(ctx).hideSuggestion(input)),
});
