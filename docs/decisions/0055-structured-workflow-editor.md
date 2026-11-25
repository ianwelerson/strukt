# 0055: Workflows are edited step by step, checked by one shared schema

Status: accepted on 13 November 2026 (R3-6). The owner found the Workflow tab unclear and its YAML text box hard to use, and wanted a project's workflow to start from the app's and to be saved in the repo.

## Decision

1. **One schema, two places.** A workflow file's shape and its checks live in `@strukt/shared` (`checkWorkflow`, `workflowYaml`), browser-safe. The engine's `parseWorkflow` and the app's editor use the same checks. Each problem carries its path (`['phases', 2, 'requirements']`) and plain words, so the editor shows it next to the field and the engine's refusal names the step ("Step 3 (Review): …").
2. **Structured editor, YAML on disk.** The editor holds a draft (name, description, steps with type, instructions and requirements) and saves YAML made from it, through the existing `workflows.save`. The file format and the router don't change. Comments in a hand-written file are not kept when it is saved from the editor. **View as file** is read only.
3. **The app's workflow is the base.** A project follows the app's workflow (`workflow.default` at the app level) until you customize it. Customize copies the workflow in use into a new project workflow and sets the project's `workflow.default` to it. Reset clears the project's choice and removes that workflow after a confirm. Built-in workflows are copied, never changed, at both levels.
4. **Saved where the project's settings are.** When the project's repo is on this Mac the workflow goes to `.strukt/workflows/<id>.yaml` (`apps/<app>/workflows/` for an app) and the choice to `project.json`, both offered to the config space. Otherwise both stay in the app's database. The engine reads the repo's files before it lists or gets a project's workflows, and when a space names a workflow it hasn't read yet.

## Why

- Two copies of the rules would drift. One schema means a workflow the editor accepts is one the engine accepts.
- Starting from a copy of the app's workflow keeps a project's custom one close to what the team already uses, and Reset is a clear way back.

5. **A workflow removed from the repo goes, and Strukt asks about it** (owner, 13 November 2026). When a pull, a teammate's commit or a branch switch deletes a project workflow's file, Strukt removes the workflow too. Only workflows Strukt read from or saved to the repo count (it records the file), and only once the file stays gone while the repo is unchanged for 10 s with no git operation in progress, so a checkout half done never removes anything. Spaces already following it keep a copy of its last definition until they finish. New spaces follow the app's workflow when it was the project's choice: Strukt doesn't edit the repo's `project.json`, a choice naming a missing workflow falls back to the app's. The card and the project's Workflow tab offer **Use the app's** to clear that choice, a change to `project.json` to commit when the project keeps its settings in the repo (owner, 14 November 2026). A Needs you card, also on the project's Workflow tab, offers **Make a new workflow from it** (the editor, prefilled, saving a new workflow with a new generated id where the project keeps its settings) or **Dismiss**, for good. A file that comes back later is read again and closes the card.

- The repo is where the team shares a workflow, so its file going means the team dropped it. Asking first keeps the steps when it was a mistake, and the wait for a settled repo keeps a checkout in progress from removing anything.

## Not decided here

- Ids from the workflow's name instead of generated ones. They stay generated (`wf_…`).
