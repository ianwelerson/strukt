/**
 * The dashboard's views and the keys of every action in them. Each action is one procedure
 * of the daemon's router; the parity test fails when the router has an action with no key
 * here. Keys are one character, or two after a group key ("p o": pull request, open).
 */
export type ViewId =
  'home' | 'work' | 'spaces' | 'inbox' | 'reviews' | 'activity' | 'outbox' | 'skills' | 'settings';

export interface Binding {
  /** "a", or a group key and a key: "p o". */
  keys: string;
  path: string;
}

export interface ViewDef {
  id: ViewId;
  /** The digit that opens it. */
  key: string;
  title: string;
  /** Group keys and what they hold. */
  groups?: Record<string, string>;
  bindings: Binding[];
}

/** Keys the dashboard keeps for itself in every view. */
export const GLOBAL_KEYS: Record<string, string> = {
  '1-9': 'Open a view',
  'j k ↑ ↓': 'Move',
  Enter: 'Show details',
  r: 'Reload',
  '.': 'Show what the last action returned',
  ':': 'Run any command',
  '?': 'Show keys',
  Esc: 'Back',
  q: 'Quit',
};
const RESERVED = new Set(['q', 'r', '.', ':', '?', 'j', 'k', ...'123456789']);

const b = (keys: string, path: string): Binding => ({ keys, path });

export const VIEWS: ViewDef[] = [
  {
    id: 'home',
    key: '1',
    title: 'Home',
    groups: { m: 'Memory', p: 'Project chat', g: 'Dashboards', D: 'Dashboard builder' },
    bindings: [
      b('i', 'home.send'),
      b('S', 'home.stop'),
      b('c', 'home.confirm'),
      b('x', 'home.decline'),
      b('h', 'home.draftHandover'),
      b('n', 'home.newChapter'),
      b('M', 'home.setModel'),
      b('A', 'home.setProvider'),
      b('b', 'home.brief'),
      b('d', 'home.digest'),
      b('w', 'spaces.answerWelcomeBack'),
      b('m a', 'home.remember'),
      b('m e', 'home.editMemory'),
      b('m d', 'home.forget'),
      b('m s', 'settings.setHome'),
      b('p i', 'projectChat.send'),
      b('p S', 'projectChat.stop'),
      b('p c', 'projectChat.confirm'),
      b('p x', 'projectChat.decline'),
      b('p n', 'projectChat.newChapter'),
      b('p m', 'projectChat.setModel'),
      b('p a', 'projectChat.setProvider'),
      b('p e', 'projectChat.explore'),
      b('p d', 'projectChat.dashboard'),
      b('D s', 'dashboardChat.start'),
      b('D i', 'dashboardChat.send'),
      b('D S', 'dashboardChat.stop'),
      b('D C', 'dashboardChat.clear'),
      b('D c', 'dashboardChat.confirm'),
      b('D x', 'dashboardChat.decline'),
      b('D m', 'dashboardChat.setModel'),
      b('D a', 'dashboardChat.setProvider'),
      b('g d', 'home.dashboard'),
      b('g r', 'dashboards.refresh'),
      b('g a', 'dashboards.approve'),
      b('g b', 'dashboardBuilder.build'),
      b('g c', 'dashboardBuilder.change'),
      b('g t', 'dashboards.test'),
      b('g s', 'dashboards.files.save'),
      b('g x', 'dashboards.files.remove'),
      b('g y', 'dashboards.files.copy'),
      b('g u', 'dashboards.allowUnmarked'),
      b('g v', 'dashboards.setView'),
      b('g S', 'dashboards.changes.save'),
      b('g C', 'dashboards.changes.commit'),
      b('g k', 'dashboards.repo.connect'),
      b('g K', 'dashboards.repo.disconnect'),
      b('g f', 'dashboards.repo.fetch'),
      b('g p', 'dashboards.repo.share'),
      b('g o', 'dashboards.repo.resolve'),
    ],
  },
  {
    id: 'work',
    key: '2',
    title: 'Work',
    groups: { h: 'Scheduled briefs' },
    bindings: [
      b('a', 'queue.addBrief'),
      b('A', 'queue.addItem'),
      b('e', 'queue.update'),
      b('m', 'queue.move'),
      b('l', 'queue.saveForLater'),
      b('u', 'queue.queueAgain'),
      b('x', 'queue.remove'),
      b('s', 'queue.startNow'),
      b('R', 'work.refresh'),
      b('t', 'work.moveStatus'),
      b('P', 'work.setPriority'),
      b('T', 'work.setTitle'),
      b('N', 'work.setAssignee'),
      b('c', 'tickets.create'),
      b('p', 'work.setProject'),
      b('w', 'work.start'),
      b('o', 'work.startIteration'),
      b('S', 'governor.setSlots'),
      b('D', 'queue.detach'),
      b('h a', 'triggers.add'),
      b('h e', 'triggers.update'),
      b('h n', 'triggers.runNow'),
      b('h x', 'triggers.remove'),
    ],
  },
  {
    id: 'spaces',
    key: '3',
    title: 'Spaces',
    groups: {
      c: 'Agent',
      h: 'Chapters',
      d: 'Changes',
      w: 'Workflow',
      g: 'Checks',
      i: 'AI review',
      p: 'Pull request',
      y: 'Verify',
      x: 'Run command',
    },
    bindings: [
      b('n', 'spaces.create'),
      b('e', 'spaces.rename'),
      b('l', 'spaces.linkTicket'),
      b('a', 'spaces.archive'),
      b('u', 'spaces.restore'),
      b('t', 'spaces.retry'),
      b('O', 'spaces.openReviewed'),
      b('m', 'spaces.setMode'),
      b('f', 'spaces.setPriority'),
      b('P', 'spaces.push'),
      b('s', 'ai.send'),
      b('S', 'ai.stop'),
      b('L', 'limits.carryOn'),
      b('c n', 'ai.sendNow'),
      b('c x', 'ai.cancelWaiting'),
      b('c m', 'ai.setModel'),
      b('c p', 'ai.setProvider'),
      b('c k', 'ai.compact'),
      b('c t', 'ai.takeOver'),
      b('c b', 'ai.handBack'),
      b('c e', 'ai.editMessage'),
      b('c r', 'ai.revertAttempt'),
      b('c u', 'ai.undoRevertAttempt'),
      b('c l', 'spaces.setAutonomy'),
      b('c s', 'spaces.setStatusLine'),
      b('c o', 'askTabs.open'),
      b('c a', 'askTabs.ask'),
      b('c w', 'askTabs.close'),
      b('M', 'spaces.message'),
      b('h d', 'chapters.draftHandover'),
      b('h s', 'chapters.start'),
      b('h a', 'chapters.ask'),
      b('h r', 'chapters.rename'),
      b('h o', 'spaces.spinOff'),
      b('d k', 'ai.keepHunk'),
      b('d r', 'ai.revertHunk'),
      b('w c', 'workflows.check'),
      b('w s', 'workflows.setForSpace'),
      b('w a', 'workflows.advance'),
      b('w g', 'workflows.approve'),
      b('g r', 'checks.run'),
      b('g s', 'checks.stop'),
      b('g h', 'spaces.fixHooks'),
      b('i r', 'reviews.run'),
      b('i s', 'reviews.send'),
      b('i d', 'reviews.dismiss'),
      b('p o', 'prs.open'),
      b('p u', 'prs.update'),
      b('p s', 'prs.squash'),
      b('p f', 'prs.refresh'),
      b('p b', 'prs.updateBranch'),
      b('p t', 'prs.retarget'),
      b('p q', 'prs.rerequestReview'),
      b('p i', 'prs.sendIssue'),
      b('p R', 'prs.markReady'),
      b('p n', 'prs.newIteration'),
      b('y r', 'verify.run'),
      b('y s', 'verify.stop'),
      b('y u', 'verify.uploadEvidence'),
      b('y c', 'verify.confirm'),
      b('x s', 'run.start'),
      b('x x', 'run.stop'),
      b('x r', 'run.restart'),
      b('x t', 'editor.stopTerminals'),
    ],
  },
  {
    id: 'inbox',
    key: '4',
    title: 'Needs you',
    bindings: [b('a', 'inbox.answer'), b('x', 'inbox.dismiss'), b('f', 'inbox.forgetAlwaysAllowed')],
  },
  {
    id: 'reviews',
    key: '5',
    title: 'Code Review',
    groups: { o: 'Comments' },
    bindings: [
      b('R', 'codeReview.sync'),
      b('a', 'codeReview.addByLink'),
      b('h', 'codeReview.hide'),
      b('u', 'codeReview.unhide'),
      b('c', 'codeReview.checkout'),
      b('C', 'codeReview.removeCheckout'),
      b('v', 'codeReview.review'),
      b('p', 'codeReview.preReview'),
      b('m', 'codeReview.markViewed'),
      b('d', 'codeReview.saveDraft'),
      b('t', 'codeReview.ask'),
      b('T', 'codeReview.allowTests'),
      b('I', 'codeReview.attachImage'),
      b('P', 'codeReview.post'),
      b('o a', 'codeReview.addComment'),
      b('o e', 'codeReview.updateComment'),
      b('o d', 'codeReview.removeComment'),
    ],
  },
  {
    id: 'activity',
    key: '6',
    title: 'Activity',
    groups: { g: 'Diagnostics' },
    bindings: [
      b('s', 'governor.setSlots'),
      b('p', 'governor.setPacing'),
      b('d', 'activity.measureDisk'),
      b('L', 'limits.carryOn'),
      b('g s', 'diagnostics.start'),
      b('g x', 'diagnostics.stop'),
    ],
  },
  {
    id: 'outbox',
    key: '7',
    title: 'Outbox',
    groups: { t: 'Travel' },
    bindings: [
      b('s', 'outbox.send'),
      b('x', 'outbox.discard'),
      b('t c', 'travel.check'),
      b('t n', 'travel.dismissSuggestion'),
      b('t p', 'travel.prepare'),
      b('t u', 'travel.catchUp'),
      b('t s', 'travel.setSetting'),
      b('t b', 'travel.setLowBandwidth'),
    ],
  },
  {
    id: 'skills',
    key: '8',
    title: 'Skills',
    bindings: [
      b('i', 'skills.install'),
      b('x', 'skills.remove'),
      b('u', 'skills.update'),
      b('h', 'skills.hideSuggestion'),
    ],
  },
  {
    id: 'settings',
    key: '9',
    title: 'Settings',
    groups: {
      p: 'Projects',
      e: 'Environments',
      w: 'Workflows',
      b: 'References',
      c: 'Connections',
      m: 'MCP servers',
      d: 'Editor and browser',
      a: 'Setup and advanced',
    },
    bindings: [
      b('s', 'settings.set'),
      b('u', 'settings.unset'),
      b('P', 'settings.promote'),
      b('R', 'settings.setPr'),
      b('v', 'settings.setReview'),
      b('f', 'features.set'),
      b('D', 'daemon.stop'),
      b('p a', 'projects.add'),
      b('p u', 'projects.update'),
      b('p l', 'projects.setLogo'),
      b('p i', 'projects.useRepoIcon'),
      b('p d', 'projects.remove'),
      b('p g', 'projects.clone'),
      b('p x', 'projects.stopJob'),
      b('p s', 'projects.createFromStarter'),
      b('p f', 'projects.adoptFolder'),
      b('p h', 'projects.publish'),
      b('p r', 'projects.proposeRepoSettings'),
      b('p y', 'projects.applyRepoChange'),
      b('p c', 'repoConfig.commit'),
      b('p k', 'repoConfig.openForCommit'),
      b('p n', 'repoConfig.seen'),
      b('p o', 'configSpace.add'),
      b('p w', 'configSpace.use'),
      b('e a', 'environments.add'),
      b('e u', 'environments.update'),
      b('e x', 'environments.remove'),
      b('e k', 'environments.keep'),
      b('w s', 'workflows.save'),
      b('w x', 'workflows.remove'),
      b('w n', 'workflows.recreate'),
      b('b a', 'references.add'),
      b('b u', 'references.update'),
      b('b x', 'references.remove'),
      b('b f', 'references.fetch'),
      b('c c', 'integrations.connect'),
      b('c x', 'integrations.disconnect'),
      b('c e', 'integrations.setExperimental'),
      b('c k', 'integrations.checkTracker'),
      b('c g', 'generators.configure'),
      b('c a', 'integrations.addAcpAgent'),
      b('c r', 'integrations.removeAcpAgent'),
      b('c h', 'integrations.checkAcpAgent'),
      b('c s', 'integrations.acpSignIn'),
      b('m a', 'mcp.add'),
      b('m x', 'mcp.remove'),
      b('m e', 'mcp.setEnabled'),
      b('m s', 'mcp.setSecret'),
      b('m h', 'mcp.addSecret'),
      b('m k', 'mcp.check'),
      b('m p', 'mcp.propose'),
      b('m c', 'mcp.confirmMapping'),
      b('m m', 'mcp.autoMap'),
      b('m g', 'mcp.setCategory'),
      b('m n', 'mcp.dismiss'),
      b('m u', 'mcp.lookupOfficial'),
      b('m r', 'mcp.confirmFromRepo'),
      b('m o', 'mcp.setForProject'),
      b('m l', 'mcp.signIn'),
      b('m f', 'mcp.finishSignIn'),
      b('m z', 'mcp.cancelSignIn'),
      b('m t', 'mcp.update'),
      b('m v', 'mcp.useEnvSecret'),
      b('d i', 'editor.import'),
      b('d s', 'editor.stop'),
      b('d b', 'verify.installBrowser'),
      b('d l', 'editor.setLayer'),
      b('d p', 'editor.promote'),
      b('d x', 'editor.dismissOffSuggestion'),
      b('d t', 'editor.setTheme'),
      b('d h', 'editor.installTheme'),
      b('d o', 'editor.dismissThemeOffer'),
      b('m i', 'mcp.importFound'),
      b('m q', 'mcp.callApi'),
      b('a o', 'setup.findRepos'),
      b('a g', 'setup.addProjectFolder'),
      b('a r', 'setup.removeProjectFolder'),
      b('a k', 'setup.saveAiKey'),
      b('a l', 'setup.useClaudeCli'),
      b('a t', 'setup.connectClaude'),
      b('a v', 'setup.claudeConnectCode'),
      b('a s', 'setup.saveClaudeToken'),
      b('a x', 'setup.cancelConnectClaude'),
      b('a d', 'setup.disconnectClaude'),
      b('a A', 'claudeAccounts.add'),
      b('a K', 'claudeAccounts.saveKey'),
      b('a R', 'claudeAccounts.remove'),
      b('a f', 'setup.finish'),
      b('a i', 'settings.import'),
      b('a z', 'settings.reset'),
      b('a c', 'daemon.previewCopy'),
      b('a p', 'engine.pauseAll'),
      b('a u', 'engine.resume'),
    ],
  },
];

/**
 * Actions with no key, and why: the dashboard sends them by itself, or only the app's
 * editor frame can use them.
 */
export const AUTOMATIC: Record<string, string> = {
  'presence.active': 'The dashboard sends it when it opens.',
  'outside.callTool': 'strukt mcp-server serve sends it for an outside agent.',
  'presence.beat': 'The dashboard sends it while you press keys.',
  'presence.power': 'The app sends it when the Mac sleeps or wakes.',
  'editor.open': "The editor runs in the app's window.",
  'editor.warm': "The app's window starts the editor before you open a space.",
  'editor.touch': 'The editor frame sends it while you type.',
  'editor.reportContext': 'The editor frame sends it when its open files, selection or problems change.',
  'editor.saveUserData': 'The editor frame saves your editor settings as you change them.',
  'editor.saveSnippet': 'The editor frame saves your snippet files as you change them.',
  'ai.attach': "Files are picked and attached in the app's window.",
  'queue.attach': "Files are picked and attached to a brief in the app's window.",
  'diagnostics.report': "The app's window sends it while diagnostics record.",
  'terminals.open': "Terminals open in the space's terminal dock in the app's window.",
  'terminals.write': 'The terminal dock sends what you type in it.',
  'terminals.resize': 'The terminal dock sends its size as it changes.',
  'terminals.close':
    "Terminals close from the space's terminal dock, which asks first when one runs something.",
};

export const viewOf = (id: ViewId): ViewDef => VIEWS.find((v) => v.id === id)!;

/** What one key press does in a view: run a binding, open a group, or nothing. */
export function resolveKey(
  view: ViewDef,
  pending: string | null,
  key: string,
): { binding: Binding } | { group: string } | null {
  const keys = pending ? `${pending} ${key}` : key;
  const binding = view.bindings.find((x) => x.keys === keys);
  if (binding) return { binding };
  if (!pending && view.groups?.[key]) return { group: key };
  return null;
}

/** Problems with a view's keys: duplicates, clashes with the dashboard's own keys, unnamed groups. */
export function keyProblems(view: ViewDef): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { keys } of view.bindings) {
    if (seen.has(keys)) problems.push(`${view.id}: "${keys}" is used twice`);
    seen.add(keys);
    const parts = keys.split(' ');
    if (parts.length > 2 || parts.some((p) => p.length !== 1))
      problems.push(`${view.id}: "${keys}" is not a key`);
    if (RESERVED.has(parts[0]!)) problems.push(`${view.id}: "${keys}" uses a dashboard key`);
    if (parts.length === 2 && !view.groups?.[parts[0]!])
      problems.push(`${view.id}: "${keys}" has no group named ${parts[0]}`);
    if (parts.length === 1 && view.groups?.[keys]) problems.push(`${view.id}: "${keys}" is also a group`);
  }
  return problems;
}
