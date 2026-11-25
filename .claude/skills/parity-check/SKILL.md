---
name: parity-check
description: Check that a strukt feature or delivery covers the capabilities described in the private reference notes, without copying anything. Use when planning or reviewing a feature for completeness.
---

# Feature coverage check

The local file `.private/reference-product-notes.md` (git-ignored) describes what the reference product does.

1. Read the relevant part of the notes and the matching strukt plan section.
2. List capabilities the plan misses, in your own words, as user-facing behavior ("a finished item that is reopened can start a new round in the same space").
3. Propose how strukt would do it, designed from the plan's architecture and public docs only.
4. Never copy wording, names, numbers presented as facts, file layouts or internal terms from the notes into the repo, the plan, commits or chat summaries. Never name the reference product or the company.
5. Report the gaps; change the plan only when asked (use `update-plan`).
