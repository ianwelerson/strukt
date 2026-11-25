# 0062: A calmer window, from the redesign

Status: accepted on 18 November 2026. Changes the look set by ADR 0030 (the app is the visual reference) for this redesign: the redesign's boards were the reference while it was built, and the app is the reference again from here.

## Context

The window had grown busy: a title bar with breadcrumbs, counts and a Focus button, a sidebar with project paths and branch names on every row, flat sections on Home, and borders on every card. Progress was told in words. A redesign drew every screen calmer and showed progress as shapes.

## Decision

1. **One chrome around one canvas.** Title bar, sidebar and status bar share one surface; the page sits in it with a rounded top-left corner. Every other surface is mixed from the theme's background and text (`--chrome`, `--panel`, `--well`, soft fills and text tints for each status color), so any VS Code theme still drives them.
2. **A quiet title bar.** The sidebar button and **Help** beside the window controls, **Search or run a command** (⌘K) in the middle, and **Focus mode** as an icon on the right (also ⌘. and the native menu). The breadcrumbs go. The switcher also runs New space and Add a project.
3. **The sidebar.** The views with their counts, then **Spaces** with two grouping buttons and New space, then History and Settings. Add a project is in Settings › Setup and health, Settings › Projects and the switcher. A space row shows a dot or a mark, its title, a flag and a needs-you count, then a small track of its five steps and its state. Spaces open with the full sidebar, like every view; ⌘B still remembers a choice per view.
4. **The rail lists open spaces**, each by its project's icon and a state dot, instead of projects that open a flyout.
5. **Home opens on Overview**: a row of vitals, then Needs you, the open spaces with their tracks, and the queue, as panels.
6. **The space header has two rows**: name, state, view switch and tools, then the named steps, branch, ticket and the next action.
7. **Page tabs are segmented switches** in the header (Activity), and settings groups are panels.
8. **The kit gains `Panel`, `PanelRow`, `RowText`, `QueueNumber`, `Vital`, `Vitals` and `PhaseTicks`.**

## Why

- Less to read at a glance: where work stands is a shape, not a sentence.
- The same surfaces everywhere, mixed from the theme, keep every screen consistent in any theme.

## Consequences

- The five-step track maps each workflow step to plan, build, checks, review or PR. A workflow with other steps shows where it is on that track; its own steps still show in the space.
- Tests and the performance harness that named the old labels follow the new ones.

**Update, 19 November 2026:** after trying it, Help moved to the title bar, Focus mode came back as a title bar icon, and Add a project left the sidebar. A box never sits inside another box: lists inside a panel use the panel's lines. Dialogs that show something close with an X in the corner. Ones that ask keep Cancel. Home's Overview gains **Spaces today** (each open space's day as lanes, read from its status changes and the governor's freezes), the **Morning brief** panel (today's brief, without the chat's lead-in) and the chat beside it, which takes the side column.
