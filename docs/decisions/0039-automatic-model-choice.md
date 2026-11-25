# 0039: Automatic model choice, by the kind of work

Status: accepted on 10 November 2026. Amends ADR 0020's model list and the plan's AI provider settings.

## Decision

1. **One switch, Choose the model for each kind of work** (`ai.autoModel`, Settings › AI › Provider), on by default. A project can set its own. Where you haven't picked a model, each kind of work starts on the model and effort that fits it. A model you pick still wins: in Settings (`ai.model`, `ai.effort`), for a project, for a space (the composer) or for a chat. Off, work without a picked model uses the provider's default, as before. Settings lists what each kind of work starts on under the switch (`ai.routes`).
2. **Rules name tiers, not models.** Every model a provider offers carries a tier (small, balanced, frontier, flagship) and a version (`ModelInfo.tier`, `version`). The rules live in `@strukt/providers` (`routing.ts`) and are shared by every agent provider:

   | Kind of work                                     | Tier     | Effort |
   | ------------------------------------------------ | -------- | ------ |
   | Spaces (everyday engineering)                    | frontier | medium |
   | Items estimated 2 or less                        | balanced | medium |
   | Items estimated 5 or more, refactors, migrations | flagship | medium |
   | Home and project chats                           | balanced | medium |
   | Reviews (Code Review, pre-review)                | balanced | medium |
   | Sub-agents that search and read                  | small    | medium |
   | Titles, summaries and sorting                    | small    | medium |

   The newest model of a tier is used. When a tier has no model, the nearest one is used (the bigger one on a tie). A smaller model than planned starts one effort level higher (up to high), a bigger one a level lower. A provider whose models carry no tier gets its default model at the work's effort.

3. **Stepping up** (`stepUp`): effort first, up to high. Past high, the next tier up at medium. Large items use the flagship tier, or the frontier tier at high when there is none.
4. **New Claude models need no code change.** The Claude provider knows its families (Haiku small, Sonnet balanced, Opus frontier, Fable flagship) with their prices and default effort. A newer version of a family that the account lists (`claude-opus-5-6`) is learned, priced and picked, and replaces the older one in the picker. Older versions an account lists are left out. Fable is offered only when the account lists it. Mythos is not offered. Opus 5.5's default effort is now medium, its own default.
5. **Sub-agents.** With automatic choice on, a Claude session gets an `Explore` sub-agent on the small tier that searches and reads (Read, Grep, Glob, Bash through the guard) and never edits. Edits and judgment stay on the main model. `ai.subAgents` (0 to 16, default 3) is now enforced per space and per chat by Strukt's requirement, under the governor's memory limits. 0 turns them off (the provider hides the tool). Home and project chats can now start sub-agents too, with Strukt's tools only.
6. **Small calls** (titles, summaries, handovers) take the small route when the switch is on, at medium effort. Off, Haiku 5.5 at low as before.
7. **A chapter keeps its model.** The route is read when a chapter starts. Switching models mid-chapter would rewrite the prompt cache and drop earlier reasoning, so it is left to you.

## Why

- Cost and speed per finished task depend more on fitting the model to the work than on any one default. Well-scoped and repeated work does well on a mid-size model. High-volume calls with answers that are easy to check do well on the small one. Only the hardest work needs the largest.
- Raising effort is a finer and cheaper dial than changing models, until effort goes past high.
- Naming tiers instead of model ids keeps the rules right when new models ship, and lets other agent providers share them by giving their models tiers.

## Consequences

- `ModelInfo` gains `tier`, `version` and `onlyWhenListed`. `SessionOptions` gains `subagents`.
- `ai.effortLarge` applies only with the switch off. It hides while the switch is on.
- Sonnet 5.5's cache-read price is corrected to $0.10 per million tokens.
- The plan needs republishing.
