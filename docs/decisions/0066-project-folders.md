# 0066: Projects can live in different folders

Status: accepted on 22 November 2026. Extends first-run setup's code folder (D17.1, ADR 0012) and Add a project's clone and starter flows.

## Decision

1. **The code folder stays, as the default.** `setup.codeFolder` is the **Default folder for new projects**: new clones and new projects go there unless you choose another folder. Nothing is migrated.
2. **More folders to look in.** `setup.projectFolders` is a list of full folder paths, each once, at most 50. Empty means only the code folder. Settings › Setup and health and setup's folder step show it as **Also look for projects in**, with **Add folder…** and **Remove**. Choosing a listed folder as the default takes it off the list. The default can't be removed: choose another default instead.
3. **Discovery reads every folder.** `setup.codeRepos` lists the repos in each folder (one level deep, as before) and the other repos right beside the projects you added (one level, in their parent folder), each with the folder it was found in. A folder that is gone or blocked by macOS is skipped and `setup.projectFolders` says why, so one bad folder never hides the rest. Finding a copy you already have before a clone looks in every folder too.
4. **Clone and create ask where.** `projects.clone`, `projects.createFromStarter` and `projects.adoptFolder` take an optional `folder`. The engine checks it is a full path that exists, is a folder and is writable, and that the new folder isn't there yet. Left out, it is the code folder, as before.
5. **The window never names a folder itself.** A target folder must be one you picked in the folder dialog (in the main process) or one of your project folders as the engine names them. Adding a folder to look in opens the dialog in the main process too. Removing one goes through the bridge, since it only stops looking.
6. **The list stays on this Mac.** Like the code folder, it never travels in a settings export.

## Why

- People keep repos in more than one place: work and personal, clients, a monorepo checkout beside older clones. One workspace folder made Add a project miss most of them, and Choose a folder… for each repo is slow.
- Keeping the code folder as the default keeps every existing setup working unchanged and gives clones a sensible place without asking.
- Looking beside projects you already added finds the obvious neighbors without a setting.

## Consequences

- `setup.codeRepos` returns `folders` and each repo's `folder`. The CLI gets `strukt setup folders`, `setup add-folder` and `setup remove-folder`, and the dashboard two keys in Settings.
- Scanning more folders reads more directories when Add a project opens. Each folder stays capped at 50 repos, one level deep.
