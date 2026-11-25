# 0002: Optional features, briefs in the queue, manual starts that never wait

Status: accepted on 5 November 2026

## Decision

1. **Features are optional.** Home, Work, Code Review, Activity, Skills, Time sheet and Travel mode can each be turned off, in first-run setup and on the Features page in Settings. Off means hidden everywhere (sidebar, switcher, status bar, Home's context) and no background jobs or polling. Data is kept. Spaces, the editor and Settings are always on.
2. **Work is a queue first, a tracker view second.** Its main item is a **brief**: a title, project, environment and the instructions the agent starts from, with no ticket. A brief starts as a normal space with the brief as its first prompt. Tracker items (Linear, GitHub, later more) sit next to briefs when a tracker is connected, and Work also runs with no tracker connected.
3. **Starting a space by hand never waits.** A space opens at once when you click New space or Start on an item, or confirm a request in Home. The memory checks and work slots apply only to queued work. Under memory pressure the engine makes room elsewhere and says so, offering _Queue it instead_.

## Why

- Many people won't use every part of Strukt (no tracker, no review duty). Hidden features should cost nothing: no UI noise, no polling, no tokens.
- Most work has no ticket. Requiring a tracker item to use the queue made the queue useless for the common case: "I know what I want built, run it next."
- A space you start yourself is a direct action. Making it wait behind the queue would feel broken; the engine protects the Mac by pacing queued work and making room, and never by blocking you.

## Consequences

- D2.9 adds a features registry. Routes, the sidebar, the switcher, the status bar, Home's snapshot and job schedulers check it.
- Briefs are a local item type in the database with the same queue fields as tracker items (D9.8).
- The engine tells queued starts from manual starts (D8.8).
- Onboarding gains a features step (D17.1).

## Amendment (9 November 2026)

With **Pace work by memory** off ([ADR 0038](0038-pace-work-by-memory-and-priority-spaces.md)), a space you start still opens at once, but its agent waits for a free work slot, priority spaces first. You set the slots, so the wait is yours to change. Send now sends a waiting message anyway. With pacing on, point 3 stands as written.
