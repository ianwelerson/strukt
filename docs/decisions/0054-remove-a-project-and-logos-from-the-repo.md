# 0054: Removing a project forgets it, and a logo is a path in the repo

Status: accepted on 13 November 2026 (R3-6). The owner asked to remove a project from Strukt without touching git, with a check for work not pushed first. A logo picked in Settings was always copied into `.strukt/icons/`, though the image is usually in the repo already, and nothing said how to commit it.

## Decision

1. **Removing forgets, never deletes.** `projects.remove` archives each open space of the project the way Archive does (uncommitted work saved as a checkpoint ref in the repo, branch kept, folder removed, its processes stopped), then deletes the project's records and the repo's record when no other project uses it. Its cards in Needs you, like a removed workflow's, close. The repo, its branches, checkpoints and `.strukt/` stay on disk. It is only yours to run (tier `never`) and takes `confirmed: true`. A space that is working or setting up has to stop first.
2. **A check before.** `projects.removeCheck` reads, without fetching: changes not committed in the main checkout and each space's folder, local branches with commits no remote branch has, and stashes. "Not pushed" means not on any remote branch, so a branch merged on the remote counts as safe. In a repo other projects share, only this project's space branches are listed.
3. **Push through the usual path.** A space's own branch can be pushed from the dialog, all picked to start with, after a confirm. Each goes through `spaces.push`, so its checks requirement, the Outbox and the hardened push apply. Branches that aren't a space's, or whose space is archived, are listed with why Strukt can't push them. Strukt never pushes the main checkout's branches.
4. **A logo is a path in the repo.** An image you pick inside the repo is used where it is; one from elsewhere is copied into `.strukt/icons/`. Either way the path is saved in the project's `.strukt/` file (`project.icon`), so a teammate who adds the repo gets it. Images named like a logo or favicon are offered from the repo. A picked image that is gone shows the detected icon, and the row says so.
5. **Every "commit it" has an action.** A setting saved in the repo shows Add to the config space (or Start a config space) in place, or that its files are in the config space already with Open the space, instead of a sentence pointing elsewhere.

## Why

- Removing a project is about Strukt's list, not the code. Deleting folders or branches would lose work Strukt can't see, and the archive flow already keeps uncommitted work safe in the repo.
- The push requirement exists so nothing leaves the Mac untested. A second push path for removal would skip it.
- Copying an image already in the repo makes a second file to commit and keep in step. A path keeps one source.

## Not decided here

- Bringing back a removed project's spaces. Their branches and checkpoint refs stay in the repo, and adding the repo again starts with no spaces.
- Pushing branches that aren't a space's from Strukt.
