---
name: update-plan
description: Change the strukt build plan (docs/plan/strukt-build-plan.html). Use when a decision, feature or step changes.
---

# Update the build plan

1. Edit `docs/plan/strukt-build-plan.html` with exact, unique replacements.
2. Keep IDs stable: never renumber existing steps. Add steps at the end of a delivery or add a delivery, and update the roadmap graph and the coverage table if they are affected.
3. Keep the style: short sentences, plain words, active voice; every step has a copyable "Build Dx.y" prompt.
4. If the decision is significant, add an ADR in `docs/decisions/`.
5. Never mention the reference product or the employer by name.
