---
name: build-step
description: Implement one step of the strukt build plan (IDs like D3.2) with tests, following the plan, the app's existing UI and the original-work rules. Use when asked to "build D3.2", "do the next step", or to continue a delivery.
---

# Build a plan step

Input: a step ID such as `D3.2` (or "the next step", which means the first unbuilt step of the current delivery).

1. **Read** in `docs/plan/strukt-build-plan.html`:
   - the step and every earlier step of its delivery;
   - the delivery's goal and acceptance criteria;
   - the subsystem sections it links, and the "Tech stack" and "Repository layout" sections.
2. **Look** at the real screens it touches and their neighbors (`pnpm --filter @strukt/ui dev` on sample data). New UI reuses their ui-kit components and patterns.
3. **Check dependencies:** if a step it depends on is not built, say so and stop.
4. **Verify third-party APIs** against the installed package types before writing code that uses them. If the plan's names are outdated, follow the types and note the change for the plan.
5. **Implement** the smallest complete version that meets the acceptance criteria. Keep the layering rule. Put new docs in `docs/`.
6. **Test**: unit and integration tests with Vitest; Playwright `_electron` for UI flows. Run them and show the result. A step is not done while tests fail.
7. **Original-work check:** read the diff against `docs/original-work.md`.
8. **Report**: what was built, how it was verified, what the plan should change (if anything), and the next step ID. Do not commit or push unless asked.
