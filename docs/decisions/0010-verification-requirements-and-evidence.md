# 0010: Verification requirements, evidence and references

Status: accepted on 5 November 2026

## Decision

1. **The three verification requirements run** (lifting point 3 of ADR 0007). Ship as draft PR's Verify
   phase uses them, and so can any workflow.
2. **A preview has to prove which commit it is.** Strukt accepts three kinds of evidence: the code
   host's deployment record, a preview URL template that contains `{sha}` or `{short}`, or a
   response header the project names. A preview built before the commit is treated as stale.
   Strukt keeps looking for a while (8 minutes by default) and then fails the requirement, naming what
   it found instead. With no evidence at all, the requirement asks you to set some up rather than pass.
3. **Skipping is limited to listed reasons:** the requirement is off; Fast mode (preview only); every
   changed file matches "Files that are not UI"; the project has no preview (reported as off,
   with how to add one); there is no visual reference (the same idea as "no ticket" for the
   wrap-up note); or you confirmed it for one commit from a dialog or the CLI (tier `never`).
4. **Checks use a browser Strukt owns.** It is a headless Chromium downloaded into Strukt's data
   folder after you confirm; a matching Playwright build already on the Mac is used until then.
   Each run starts from an empty profile. Its processes, like local checks', carry the space's
   marker so the governor counts them.
5. **Evidence never touch the branch.** Screenshots stay in the space's notes folder and reach the
   PR through the code host's image upload. Without one, a to-do lists the files.
6. **References get their own table** with a role, sizes and per-environment overrides. The
   environment's older `referenceRepos` list is left alone.

## Why

- A green requirement has to mean someone looked at this commit. A stale preview looks the same as a
  fresh one in a screenshot, so freshness needs evidence.
- Many projects have no previews. Treating that as "off" keeps Ship as draft PR usable for them
  while the reason stays visible.

## Consequences

- GitHub has no API for images in PR descriptions, so on GitHub evidence arrive as a to-do.
- The default numbers (8 minute wait, 0.2% tolerance, 4 minute reference fetch, 20 minute quiet
  period) come from the plan; the wait and tolerance are settings, the others constants.
