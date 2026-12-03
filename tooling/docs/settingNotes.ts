/**
 * The words the settings reference adds to each setting. The catalog gives the label, hint and
 * control; this file says what the setting does from your side. tooling/test/docs.test.ts fails
 * when a setting the daemon knows has no entry here, or an entry names a setting that's gone.
 */
import { FEATURES } from '../../packages/shared/src/features';

/** One entry per key of the settings catalog. */
export const CATALOG_NOTES: Record<string, string> = {
  // General
  'spaces.defaultMode':
    'Each space remembers its own mode after you switch it with ⌃⌘A or the switch in its header. This picks the mode a new space opens in.',
  'spaces.archiveDone':
    'A week after a space’s PR merges or closes, Strukt archives it: the folder goes, the branch, a checkpoint and its notes stay, and Restore brings it back.',
  'notifications.enabled':
    'Cards that need you (a batch from one turn arrives as one) and finished pre-reviews show as macOS notifications while the app is open. Off sends none. macOS’s own notification settings for Strukt apply too.',
  'skills.suggest':
    'Skills reads each project’s manifests, test and lint configs, CI workflows, Makefile and scripts on this Mac, and recommends a search for what it finds, with the reason (“harbor uses vitest”). Nothing is sent anywhere and nothing installs until you choose a skill and a scope. Off hides the recommendations. You can also hide them one by one in Skills.',
  'ai.stagedCommits':
    'The agent still commits as it works. Strukt turns those commits back into staged changes in the space, so you read and commit them yourself.',
  // AI
  'you.name':
    'Asked on the first page of setup, and you can skip it. With a name, Today opens with Good morning and your name, and Home asks what to work on by name. Empty, the greeting has no name. It stays on this Mac.',
  'experience.mode':
    'Asked in setup and changeable here. Developer is everything: the editor, files, Code Review and the terminal. Vibe coder keeps a space to its conversation and Overview, hides the editor and the terminal, explains words like repository and branch where they show, asks the AI to talk in plain words and suggest a security check, and puts Explain what changed under each reply that changed files. Nothing is removed: switch back and it all returns.',
  'experience.complexity':
    'How complex the code the AI writes may be, in either mode. Simple asks for plain code a learner can follow, with comments that teach. Standard follows the project. Advanced allows whatever the problem calls for. A project can set its own in .strukt/project.json.',
  'ai.coAuthor':
    'Off, Claude never adds itself as a co-author to commits or PRs in your spaces, and other agents are told not to. On, the agent’s own setting decides. Save it in the repo’s .strukt/project.json to share it with the team.',
  'ai.provider':
    'The agent that runs in new spaces and chapters. Claude is the main one. An experimental agent shows here, marked (experimental), only while its switch is on. Spaces, Home and reviews use it only where it is safe, and Claude everywhere else. Small calls (handovers, titles, PR descriptions) follow it, unless you choose a text generator under Small calls.',
  'ai.smallCalls':
    'Small calls are the short jobs Strukt does itself: chapter titles, handovers, PR descriptions, summaries and tracker mapping. The default agent means Claude’s small model while Claude is the default, else that agent’s own small model, else a text generator you turned on. A text generator is an experimental integration: turn it on in Settings › Connections › Experimental integrations, then choose it here and pick its model. Models on this Mac (Ollama, LM Studio) cost nothing. Others are priced from a public price list and marked estimated. When it fails, the call goes to Claude while Claude is connected, and Activity shows both calls.',
  'ai.claudeAuth':
    'Anthropic API key bills each token to your Console account. My Claude CLI login runs your own claude command with no key, so work counts against your Claude plan and waits when the plan’s limit is reached. Set it in setup’s AI provider step, which checks that the CLI is signed in.',
  'ai.autoModel':
    'On, Strukt picks the model and effort for each kind of work from what it needs. Spaces start on the frontier model at medium effort. Items estimated 2 or less and chats and reviews start on the balanced model. Items estimated 5 or more and refactors start on the flagship model when your account has one. Sub-agents that only search and read, and small calls like titles, use the small model. Models are placed by tier, so a newer model of a tier is used once your account lists it. A model or effort you pick still wins: below, for a project, a space or a chat. Off, work without a picked model uses the provider’s default. See Choosing models in the guide.',
  'ai.model':
    'The model new sessions and chats use. Automatic leaves it to automatic model choice. With that off, it means the provider’s default, Opus 5.5 for Claude. You can still change a running space’s model from its composer.',
  'ai.effort':
    'How hard the model thinks. Model’s default leaves it to automatic model choice, or to the model (medium for Opus 5.5). Higher effort is slower and spends more tokens.',
  'ai.effortLarge':
    'Used instead of Effort for queue items with an estimate of 5 or more, when automatic choice is off. Model’s default uses Effort.',
  'ai.monthlyBudget':
    'Strukt adds up this calendar month’s estimated AI cost across every project, spaces and chats, at list prices. You get a notification at the alert share and another when the budget is reached. What happens next is the setting below. 0 means no budget.',
  'ai.projectBudget':
    'The same for one project: its spaces and its project chat this calendar month. The project page’s usage card shows how much of it is used. 0 means none.',
  'ai.budgetAlertAt': 'One notification a month when a budget passes this share of its limit.',
  'ai.budgetReached':
    'Notify only lets everything go on. Pausing the queue keeps queued work from starting. Running work finishes. Holding new turns also keeps each space’s next turn waiting with a card: raise the budget a quarter, carry on once (what waits goes as one turn), or wait until next month. A project can set its own for its budget.',
  'ai.showCost':
    'Off hides the estimated cost on spaces, tiles, hover cards and the status bar, which show tokens instead. The usage dialog always shows the estimates and this month’s budget.',
  'ai.planFirst':
    'The agent writes a plan and stops. A card asks you to approve it, and only then does it write code.',
  'ai.explain':
    'When the work is done, the agent writes what it changed and how to test it. The explanation requirement checks it, and it goes into the PR description.',
  'ai.accountConnectors':
    'Lets agents use the connectors set up in your AI provider account, besides the MCP servers you added in Strukt.',
  'ai.promptSuggestions':
    'After a turn, Claude may guess your next message. It shows above the message box while the box is empty. A click puts it in the box for you to change or send. Nothing sends by itself, and no suggestion comes after the first turn, an error or a plan.',
  'ai.codeMode':
    'Experimental. The AI reaches MCP tools by writing short JavaScript that calls several tools at once, in a sandbox with no network, files or other programs. It reads only the tools it uses, and only what the code returns reaches its context. Strukt makes each call itself, so keys never reach the code. Tools that change things still ask first. Home and chats: Home and project chats. Everywhere: spaces too.',
  'ai.subAgents':
    'The most sub-agents one space or chat may run at once. 0 turns them off. When memory is tight, only one runs at a time. When it is critical, none.',
  'ai.suggestChapterAt':
    'When a space’s context passes this share, a bar above the composer suggests a new chapter.',
  'ai.saveTokens':
    'When you come back to a space whose session is large, Strukt compacts it before the next turn, so the turn costs less.',
  'ai.compactAt':
    'With Save tokens on, a resumed session above this many tokens is compacted first. After an hour idle, half this number counts.',
  'home.dailyChapter':
    'Home closes its chapter at the end of the day and starts a new one, carrying memory and open to-dos.',
  'ai.about': 'One sentence every agent in the project reads first. Set it in the project’s AI tab.',
  'queue.slots.perProject':
    'Caps how many of this project’s spaces work at once, on top of the app’s Run at once. Only a project sets it.',
  // Work and queue
  'queue.slots.mode':
    'How many queued items may work at the same time. Spaces you start yourself never wait for a slot. Big items (estimated at 5 or more) use two slots.',
  'queue.slots.ceiling': 'The most spaces Auto mode runs at once.',
  'queue.slots.fixed': 'How many spaces Fixed mode runs, as long as memory allows.',
  'spaces.runMode':
    'The How choice Add to queue starts with, and what an item added from Home or the CLI gets when it doesn’t say. Fast skips the plan, review, preview and explanation, and asks at wrap-up.',
  'spaces.decideMode':
    'The Decisions choice Add to queue starts with, and what an item added from Home or the CLI gets when it doesn’t say. Decide for me answers routine questions with the recommendation and lists its decisions in the wrap-up. It never answers publishing, deleting, merging, logins or money.',
  'spaces.autonomy':
    'What a space’s agent runs without asking. Ask often runs reads, project scripts, commits and edits in the space, and asks for the rest. Ask for risky also runs installs, other languages’ tools, scripts in the space, new branches, rebases and merges of unpushed commits, GET requests, Docker reads and local databases. It still asks before big deletes, force and history rewrites of pushed commits, sending data to other hosts and anything outside the space. Don’t ask runs every command in the space. At every level the sandbox and Strukt’s refusals hold, and pushes, pull requests, starting the Run, MCP tools and sudo, open, ssh and Docker containers ask. A new space or queue item takes this level, and each space can change its own.',
  'work.moveStarted':
    'When a space for a tracker item starts, Strukt moves the item to the tracker’s “started” status. Every other move asks you.',
  'work.suggestMoves':
    'A suggested move shows on the item: merged, or ready for review. Strukt never moves an item backwards and makes a move only after you confirm it.',
  'work.pollMinutes':
    'How often Strukt reads your assigned items from each connected tracker. Refresh on Work reads them at once.',
  'work.triggers':
    'Scheduled and triggered briefs add themselves to the queue on their schedule or event. Off, none of them adds anything, and what happened meanwhile adds none when it comes back on.',
  'work.triggersPerDay':
    'The most briefs one scheduled or triggered brief adds in a day. Run now ignores it.',
  // Pull requests
  'workflow.default':
    'The workflow id new spaces follow. Free-form has no phases. Ship as draft PR runs Scope, Build, Inspect, Open PR, Confirm and Wrap up.',
  'requirements.review':
    'Before the PR opens, a review sub-agent must have covered the newest commit and left nothing open. A review that still holds after a rebase isn’t repeated.',
  'requirements.wrapUpNote':
    'At wrap-up, one comment goes on the ticket: the PR link, one to three sentences and the evidence. Spaces without a ticket skip it.',
  'prs.openDraft': 'When the work is done, the space opens a draft PR after you confirm it.',
  'prs.oneCommit':
    'The PR must be one commit against its base. Strukt can squash it for you, or you approve keeping several.',
  'prs.evidence':
    'Screenshots, and a GIF and video for behavior, go into the PR description. On hosts without image upload, a to-do asks you to add them.',
  'prs.fixConflicts': 'Merge conflicts on an open PR go straight to the space’s agent to fix.',
  'prs.keepUpToDate':
    'When the base moves ahead, the space rebases and force-pushes safely by itself. Off, a bar offers Update branch.',
  'prs.watch':
    'What reaches Needs you once a PR is open: comments from people, failed checks, conflicts, behind base. Bots and your own comments never count.',
  'prs.runCiOnce':
    'Interim pushes skip CI, so CI runs once on the final commit. Use it only where previews don’t depend on CI.',
  'checks.timeoutMinutes':
    'The local checks run each command on the space’s exact commit, in its own process group. One still running after this long is stopped, with everything it started, and the run counts as timed out. A project can set its own.',
  'checks.quietMinutes':
    'A check command that prints nothing for this long is taken as stuck and stopped the same way. Raise it for a step that works quietly for a long time.',
  'prs.ciWaitMinutes': 'How long a space waits for the PR’s CI before it says CI is slow. It keeps checking.',
  'verify.preview':
    'The preview check opens the commit’s own preview at each screen size and takes screenshots. It fails on a preview older than the commit.',
  'verify.sizes': 'The sizes the checks browser opens pages at, as width×height.',
  'verify.tolerance':
    'The share of pixels that may differ from the design reference before the visual match fails.',
  'verify.paths': 'The pages the preview check and the visual match open, as paths.',
  'verify.nonUiFiles':
    'Patterns of files that are not UI. A change only in these files skips the visual checks.',
  'verify.waitFor': 'The checks wait for this before they take a screenshot.',
  'verify.flow':
    'Plain steps like “click Pricing, toggle Yearly”. The checks browser walks them and records the change.',
  'verify.commitHeader':
    'Lets the preview check tell which commit a preview runs, when the code host doesn’t say.',
  'verify.testEmail': 'Use an obvious test address. Production always asks first.',
  'verify.realDataRequests':
    'Requests like `POST /api/billing/*`. During checks they get a fake success. An agent can never send them.',
  // Memory
  'memory.pacing':
    'On, Strukt holds queued work, pauses heavy tool runs, stops a turn and puts editors to sleep when memory runs low, as the levels below say. Off, it still watches memory and records it in Activity, but acts on nothing: work slots alone set how much runs at once. A space you start opens at once, and its agent waits for a free slot, priority spaces first. Turning it off asks first. Turning it back on applies from the next check and stops nothing on the spot.',
  'memory.startAt':
    'Queued work starts only while at least this much memory is free. Spaces you start yourself start anyway.',
  'memory.tightBelow': 'Below this, new work waits, sub-agents take turns and idle editors go to sleep.',
  'memory.criticalBelow':
    'Below this, Strukt stops the newest turn in the space that uses the most memory (its session is kept) and the heaviest tool runs are paused.',
  'memory.emergencyBelow':
    'Below this for 20 seconds, paused tool runs are stopped. The agents themselves, MCP servers, the editor server and your own terminals are never touched.',
  'memory.swapAt': 'Critical memory pressure together with this much swap in use counts as an emergency too.',
  'memory.heavyGroupMb':
    'When memory is critical, Strukt pauses the heaviest test run, build or dev server first. A group smaller than this frees too little to be worth pausing, so it keeps running.',
  'memory.terminalWarn':
    'A space’s terminals keep running after you leave it, for up to 8 hours while its editor sleeps, and Strukt never pauses them. When they and what runs in them (a dev server, a watcher) use more than the share below, the space gets a mark in the sidebar, its details list what runs, and the memory item in the status bar says so. Open the terminal from there, or stop its terminals after a confirm. Off shows no marks.',
  'memory.terminalPercent':
    'Of this Mac’s total memory, never under 256 MB: 10% is 1.6 GB on a 16 GB Mac. The mark comes after two samples (10 seconds) over the line and goes once the terminals use under 80% of it for as long, so a dev server near the line doesn’t make it blink.',
  'memory.terminalTightPercent':
    'Used while memory is tight or worse, when the higher line is above it. A terminal holding memory matters more then.',
  'memory.warmEditors':
    'Switching to a warm editor is instant. An older one sleeps and takes a few seconds to wake. Each warm editor keeps its language servers running, so fewer saves memory. A change applies within a few seconds, and tight memory still puts every editor but yours to sleep.',
  // Time sheet
  'time.workingDay':
    'Counted uses the time you were at the Mac. Fixed spreads your day over a set number of hours.',
  'time.hours': 'The length of a fixed working day.',
  'time.breakMinutes': 'A break shorter than this still counts as working time.',
  // Today
  'today.workDays':
    'Days off get no plan, no meeting start entries and no standup. The brief says it is a day off.',
  'today.workStart': 'Free blocks start here. Use 24-hour time, like 09:00.',
  'today.workEnd': 'Free blocks end here, and nothing is planned after it.',
  'today.briefAt':
    'The brief is built from your calendar, trackers, pull requests and what happened overnight. It is ready from this time, or the first time you open Strukt that day.',
  'today.endDayAt': 'A card offers End the day from this time until midnight. It is never a pop-up.',
  'today.minBlockMinutes': 'A gap shorter than this between meetings is left alone.',
  'today.bufferMinutes': 'This much time before each meeting stays free, so you join on time.',
  'today.agentsBeforeMeetings':
    'Once you approve the plan, the next queued items start a few minutes before a meeting of 30 minutes or more, one minute apart, when memory and slots allow. A block after the meeting is kept to review what they made.',
  'today.meetingAlertMinutes':
    'One alert per meeting, never for one you declined, one that was cancelled, a free one or one that already started.',
  'today.notesKeepDays':
    'Meeting notes and their ticket drafts stay in Strukt’s data folder on this Mac, never in the repo.',
  'today.menuBarNext': 'The menu bar shows the next meeting or plan entry, like Standup in 12 min.',
  'today.ai':
    'Off, Today is written from your data with no model. On, a small model polishes the standup (it may not add a ticket or PR), proposes action items from notes and drafts replies. Each call is within your AI budgets.',
  'focus.letBlockingThrough':
    'An approval an agent is waiting on still shows while you focus, so its work doesn’t stall.',
  'focus.shortcut':
    'The exact name of one of your Shortcuts. Strukt runs it only when it is in your Shortcuts list.',
  // Travel
  'travel.probeUrl':
    'Strukt checks every 30 seconds whether this Mac is online. Use an https address you trust if the default is blocked where you work.',
  // Prompts
  'prompts.space': 'Rules for every space, like the test command to run or a library to prefer.',
  'prompts.review':
    'What every review should also check. It is added after the review prompt in Settings › Code Review, in Review with AI and in the review requirement.',
  'prompts.pr':
    'It reaches the space’s instructions and the PR description Strukt drafts, after the PR description prompt in Settings › Pull requests.',
  'prompts.commits': 'How commit messages should read, like a prefix or a ticket key.',
  'prompts.wrapUp': 'What the wrap-up note on the ticket should include.',
  'prompts.explanation': 'What the summary and How to test in the PR description should cover.',
  // Appearance
  'appearance.density': 'Compact tightens rows and padding across the app.',
  'appearance.reducedMotion': 'On turns off the app’s animations. System follows macOS.',
  // Editor
  'editor.mode':
    'Whether spaces get the editor. Auto keeps it on and suggests Off when none of the project’s languages has editor tooling. Off opens spaces in AI mode and starts no editor server or frame for them (ADR 0035).',
  'editor.explorerRoot':
    'For a project that is one app of a monorepo: the explorer opens at the app’s folder, or at the repo root.',
  // Advanced
  'experimental.integrations':
    'Lets experimental integrations run. Each one also has its own switch in Settings › Connections › Experimental integrations, and turning one on asks you first and names what isn’t checked. Off turns every one off: nothing is registered, checked or started. See [Services](../services.md#experimental).',
  'advanced.mcpServer':
    'Off by default. When on, an agent outside Strukt that runs strukt mcp-server serve can list spaces, read their timeline, conversation and ports, and propose a message, which waits for you in Needs you.',
  'advanced.devPreview':
    'For people building Strukt. A development build copies your data next to the real folder and runs on the copy, named Strukt Preview with its own badge. It starts no work and no agents. A packaged app ignores it.',
  'diagnostics.record':
    'The engine samples memory and CPU per process, event loop lag, procedure and call timings, the window’s long tasks and switches, governor decisions and its own warning and error log lines, into `diagnostics/` in the data folder. No keys, prompts, file contents or chat text are recorded, and nothing is sent anywhere. Sampling pauses while memory is critical. Same as `strukt diagnostics start` and `stop`. See [Troubleshooting](../troubleshooting.md#local-diagnostics).',
  'diagnostics.intervalSeconds':
    'How often the recorder takes a sample while it is on. Shorter catches more, and costs a little more.',
  'diagnostics.maxMb': 'When the samples take more than this, the oldest hours are removed.',
  'diagnostics.keepDays': 'Samples older than this are removed, whatever their size.',
};

/**
 * Settings the daemon has that the catalog doesn't draw: rows on a section's own page (with
 * `section`), or keys set from other screens or kept by Strukt (without).
 */
export const OTHER_SETTINGS: Record<
  string,
  { section?: string; group?: string; label: string; text: string; default?: string }
> = {
  ...Object.fromEntries(
    FEATURES.map((f) => [
      `features.${f.id}`,
      { section: 'features', label: f.label, text: f.description, default: f.default ? 'On' : 'Off' },
    ]),
  ),
  'policy.alwaysAllow': {
    section: 'ai',
    label: 'Runs without asking',
    text: 'Commands and MCP tools you chose Always allow for on an approval card, by project. They skip the card in that project only, never a rule that refuses them. Listed in each project’s AI tab, and for Home in Settings › AI, each with Remove. Kept on this Mac, never in the repo.',
    default: 'None',
  },
  'skills.hiddenSuggestions': {
    label: 'Dismissed skill recommendations',
    text: 'The recommendations you dismissed in Skills, by project and search word. Dismissed in one project, a word still shows for the others. Bring them back from Skills’ dismissed list.',
    default: 'None',
  },
  'memory.keepAwake': {
    section: 'general',
    group: 'Mac',
    label: 'Keep the Mac awake while work runs',
    text: 'Keeps the Mac from idle sleep while an AI turn runs. It sleeps as usual when nothing runs.',
    default: 'On',
  },
  'memory.keepAwakeThroughLimit': {
    section: 'general',
    group: 'Mac',
    label: 'Stay awake while a usage limit resets',
    text: 'So work carries on when the limit resets overnight.',
    default: 'Off',
  },
  'review.sync': {
    section: 'review',
    group: 'Code Review',
    label: 'Sync PRs waiting for my review',
    text: 'Strukt looks every 4 minutes, on each code host you connect.',
    default: 'On',
  },
  'ai.claudeAccounts': {
    section: 'ai',
    group: 'Provider',
    label: 'Other Claude accounts',
    text: 'Each with a name, its own sign-in in the Keychain and its own Claude Code folder in Strukt’s data folder. Added and removed in Settings › Connections › Claude accounts. Pick one like any provider, for the app, a project or a space.',
    default: 'None',
  },
  'experimental.providers': {
    section: 'advanced',
    group: 'Experimental',
    label: 'Each experimental integration',
    text: 'One switch per experimental integration, on its card in Settings › Connections › Experimental integrations. Turning one on confirms first and also turns on Experimental integrations.',
    default: 'Every one off',
  },
  'gitlab.url': {
    section: 'advanced',
    group: 'Experimental',
    label: 'GitLab address',
    text: 'Where the experimental GitLab code host connects: gitlab.com or your own GitLab server. Set it on the GitLab card in Settings › Connections › Experimental integrations, with your token. It has to be https, and your token goes to this address only.',
    default: 'https://gitlab.com',
  },
  'experimental.acpAgents': {
    section: 'advanced',
    group: 'Experimental',
    label: 'Local ACP agents',
    text: 'Agents you installed that speak the Agent Client Protocol, each with its program, arguments, name and state folder. Add, check and remove them in Settings › Connections › Experimental integrations, or with strukt connections add-acp-agent. Each starts off and turns on like any experimental integration. Keys stay in the Keychain. `settings set` can’t change it.',
    default: 'None',
  },
  'ai.generators': {
    section: 'ai',
    group: 'Small calls',
    label: 'Each text generator',
    text: 'Each text generator’s address and model, set under Small calls when you choose one. Its key is in the Keychain, never here.',
    default: 'Their own addresses, no model',
  },
  'review.syncOff': {
    section: 'review',
    group: 'Code Review',
    label: 'Sync, per code host',
    text: 'One switch per connected code host, under Sync PRs waiting for my review.',
    default: 'Every host on',
  },
  'review.preReview': {
    section: 'review',
    group: 'Code Review',
    label: 'Pre-review automatically',
    text: 'A short first opinion on each new PR, with a notification. One runs at a time, only when memory allows, on the small model.',
    default: 'Off',
  },
  'review.model': {
    section: 'review',
    group: 'Code Review',
    label: 'Review model',
    text: 'The model Review with AI and the review chat use. Empty means the provider’s default.',
    default: 'Provider’s default',
  },
  'review.effort': {
    section: 'review',
    group: 'Code Review',
    label: 'Effort',
    text: 'The review session’s effort.',
    default: 'Model’s default',
  },
  'review.runTests': {
    section: 'review',
    group: 'Code Review',
    label: 'Run tests in review checkouts',
    text: 'Ask lets the review chat run tests in a PR’s checkout once you allow it on that PR. Never keeps every review read-only.',
    default: 'Ask',
  },
  'prs.descriptionPrompt': {
    section: 'prs',
    group: 'PR description',
    label: 'How the description is written',
    text: 'The instructions Strukt drafts a PR description with. It starts as the built-in prompt, and Reset to default brings that back after a confirm. The description always has What changed and How to test, whatever the prompt says, and falls back to a plain one when the draft has neither. Your Pull requests addition in Prompts is added after it. Markdown, in the prompt editor with a preview.',
    default: 'The built-in prompt',
  },
  'review.prompt': {
    section: 'review',
    group: 'Review prompt',
    label: 'What a review looks for',
    text: 'What to look for, used by both Review with AI and the review requirement in spaces. It starts as the built-in prompt, and Reset to default brings that back after a confirm. Staying read-only and the report’s format are always built in, so a changed prompt can’t make a review post, push or break its answer. Your Review brief in Prompts is added after it. Markdown, in the prompt editor with a preview.',
    default: 'The built-in prompt',
  },
  'review.checkoutRoot': {
    section: 'review',
    group: 'Code Review',
    label: 'Checkout location',
    text: 'Each PR gets its own detached worktree, removed when it closes. Empty puts them in Strukt’s data folder.',
    default: 'In Strukt’s data folder',
  },
  'travel.lowBandwidth': {
    section: 'travel',
    group: 'Travel mode',
    label: 'Low-bandwidth mode',
    text: 'Local-only work, one space at a time, trackers paused. Requirements are never skipped. Only you can switch it.',
    default: 'Off',
  },
  'travel.suggest': {
    section: 'travel',
    group: 'Travel mode',
    label: 'Offer it when the connection is slow',
    text: 'When calls start timing out, Strukt offers low-bandwidth mode. Only you turn it on.',
    default: 'On',
  },
  'queue.paused': {
    label: 'Pause queue',
    text: 'Set by Pause queue in Work’s Run at once control and Start queued work in Activity. Off holds new starts. Running work continues.',
  },
  'verify.cmsTokenParam': {
    label: 'CMS preview token parameter',
    text: 'The query parameter a preview reads a CMS preview token from. Empty sends none. Set with the CLI.',
  },
  'home.suggestChapter': {
    label: 'Suggest one when context passes',
    text: 'In Home’s Memory panel: Home suggests a new chapter when its context passes Suggest a new chapter above.',
  },
  'home.autoChapter': {
    label: 'Start it automatically instead of suggesting',
    text: 'In Home’s Memory panel: Home starts the new chapter itself.',
  },
  'home.morningBrief': {
    label: 'Morning brief',
    text: 'Home writes a brief of what happened since you last looked. On by default. Set with `strukt settings set-home`.',
  },
  'home.briefAt': {
    label: 'Morning brief time',
    text: 'When the morning brief is written, local time (HH:MM). 09:00 by default. Set with `strukt settings set-home`.',
  },
  'home.digestMinutes': {
    label: 'Digest every',
    text: 'Home batches what happened into one digest this often, in minutes; 60 by default, 0 turns digests off. Set with `strukt settings set-home`.',
  },
  'setup.completedAt': {
    label: 'Setup finished',
    text: 'When first-run setup finished. Strukt keeps it; 0 means setup opens on the next start.',
  },
  'today.hiddenCards': {
    label: 'Hidden on Today',
    text: 'The setup cards you hid on Today, like Connect your calendar. Settings › Today lists them with Show again. Kept on this Mac.',
  },
  'setup.codeFolder': {
    label: 'Default folder for new projects',
    text: 'Where your code lives, and where new clones and new projects go unless you choose another folder. Setup looks for git repos here and leaves them as they are.',
  },
  'setup.projectFolders': {
    label: 'Also look for projects in',
    text: 'More folders Strukt looks for git repos in, besides the default folder. Empty means only the default folder. Set in Settings › Setup and health, or with `strukt setup add-folder` and `strukt setup remove-folder`. Nothing in them changes.',
  },
  'telemetry.enabled': {
    label: 'Telemetry',
    text: 'Always off. Strukt sends no telemetry, and this key can’t be turned on.',
  },
};
