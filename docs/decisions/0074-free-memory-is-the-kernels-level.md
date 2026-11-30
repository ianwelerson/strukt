# 0074: Free memory is the kernel's level

Status: accepted on 29 November 2026.

## Decision

1. **Free memory is `kern.memorystatus_level`,** the share of memory macOS counts as available, 0 to 100. The engine (native addon) and Strukt for Orca (`sysctl`) both read it.
2. **The page count is the fallback.** When the level can't be read, free memory is free, inactive, speculative and purgeable pages over total, as before.
3. **The lines stay the same:** start at 40%, Tight below 25%, Critical below 12%, with the same margins and hold. High pressure from macOS still means Critical.

## Why

- The page count leaves out compressed memory and file cache macOS can reclaim at once. On a Mac with 16 GB it read about 31% while macOS read 61% and reported normal pressure, so the queue held work that had room.
- The level is what macOS decides pressure on, so Tight and Critical now arrive when the Mac is short of memory.

## Consequences

- Queued work starts on its own on Macs that the page count kept Tight.
- Both measures are a share of memory, so the settings keep their meaning. A soak checks the lines against real load.
