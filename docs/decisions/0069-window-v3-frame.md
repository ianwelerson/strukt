# 0069: Window v3, one bar per screen

Status: accepted on 23 November 2026. Replaces the title bar and the per-screen headers of the shell (D2, ADR 0030's look), and the auto rail rule of the space screen.

## Decision

1. **No title bar** (replaced on 25 November 2026, see the update below). The window controls sit at native size in the sidebar's top row, on the center line of the bar beside it (20 px in, centered on 48 px). Search moves to the top of the sidebar (⌘K), the sidebar toggle sits in that top row, and in a development build the Preview pill does too.
2. **One 48 px bar per screen** (`shell/TopBar`): the title on the left, the view switch centered on the content, actions on the right with the primary last. Home, Work, Code Review, Activity, Skills, MCP, Help, Settings, a project and a space all use it, so a screen's title and counts come from one place. The bar is the window's drag area.
3. **A space has one 36 px row under its bar** (`views/SpaceRow`), the same in Overview, AI and Editor: the step track, the current step, the ticket and the time. Controls that belong to one view sit at its right end. The branch lives in the status bar.
4. **Narrow windows.** Below 1,180 px the sidebar folds to the 64 px rail on every screen, and a space's side panel is closed and opens as a modal sheet with a scrim. Focus moves into the sheet and stays, Esc or a click on the scrim closes it and focus goes back to the panel toggle. The sheet stops above the content's composer. ⌘B still opens the full sidebar by hand.
5. **The rail tells spaces apart:** each space's initials on its project's color, its state's mark, and a tooltip with its title, state and project.
6. **Focus mode (⌘.)** hides the sidebar and the side panel. The bar, the row, the content and the status bar stay. The left edge peeks the sidebar in.
7. **F6 and ⇧F6** move between the window's areas: sidebar, bar, row, content, panel and status bar.
8. **One set of state words** (`data/spaceState`): Needs you, Working, Paused for memory, Paused for usage, Sign-in failed, Offline, Setting up, Setup failed, Draft PR, PR open, PR approved, Changes requested, Closed, Merged. Each has its own icon in the sidebar and the rail. A space in review takes its word from its PR as the engine last polled it (24 November 2026): a closed or merged PR first, then changes requested, a draft, approved, and open. A PR closed without merging keeps its word ("PR #N closed") and muted tone but groups and counts under Needs you, not In review, since what happens next is yours (reopen it, start over or archive). "Your turn" and "Running" as a space's state are gone.
9. **One running count.** "N of 4 running" counts spaces working or setting up, in the status bar and on Home, with "pacing off" and "queue paused" added when they apply.
10. **The status bar** shows Needs you, the space's branch (no ahead or behind), the extras (installing, connecting, sample data, queue paused, travel), memory, the running count, the engine, AI today and Update ready. While the engine is stopped the live numbers read "–" and Needs you goes.
11. **Tokens.** `line-ctl` outlines controls at 3:1 on every surface. `fg-lo` meets 4.5:1 on the selected row too. Focus is a 2 px accent ring 2 px out. Small icon buttons are 24 px, 4 px apart. View switches are tab lists whose tabs name the content (`aria-controls`); option switches are radio groups.

## Why

- The 40 px title row held four controls and pushed every screen down, and each screen drew its own header at its own size. One bar puts the title, the switch and the actions in the same places everywhere.
- The side panel should give way before the navigation, and a sheet keeps the content readable at 1,000 px.
- The same state had several names ("Your turn", "Running", "Paused"), and color was the only difference between some marks.

## Consequences

- `--h-titlebar` is gone; `--h-bar`, `--h-row`, `--w-rail` (64) and `--w-panel` (360) size the frame. The desktop window moves its traffic lights to x 20, y 17.
- History and Settings are icons in the sidebar's foot with Activity. On Settings the left icon goes. (25 November 2026: Skills and MCP moved up to the views, and Help to the title row.)
- Tests that found a view switch as a radio find it as a tab.

## Update, 25 November 2026: a title row again

With the sidebar folded to the rail, the window controls took the top of the rail and pushed the fold toggle and Search below them. The window now has a 40 px title row across its whole width: the window controls (16 px in, centered on the row), the sidebar toggle, Search and switch (⌘K) centered on the window, and on the right the Preview pill in a development build and Help (⌘?). A line separates it from the sidebar and the screen below. The row is the drag area. Skills and MCP join Home, Work and Code Review in the sidebar's views, and its foot keeps Activity, History and Settings. The sidebar and the rail start right under it, with no top row of their own, and focus mode needs no inset for the controls. Each screen keeps its own 48 px bar under the title row.
