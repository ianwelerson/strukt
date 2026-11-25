/**
 * Strukt's color tokens. Each maps to a CSS variable (`--<name>`) and, where VS Code has one,
 * to a workbench theme color. Defaults are One Dark Pro Night Flat, as in the UI mock.
 */
export const COLOR_TOKENS = [
  'bg',
  'nav',
  'raised',
  'raised-2',
  'input',
  'hover',
  'sel',
  'line',
  'line-2',
  'line-3',
  /** Outlines of controls (fields, switches, checkboxes): 3:1 on every surface they sit on. */
  'line-ctl',
  'fg',
  'fg-hi',
  'fg-lo',
  'muted',
  'accent',
  'accent-2',
  'on-accent',
  'blue',
  'green',
  'red',
  'yellow',
  'orange',
  'purple',
  'cyan',
  'tab-row',
  'tab',
  'tab-hover',
  'tab-on',
  'tab-fg',
  'tab-on-fg',
  'tab-on-edge',
] as const;

export type ColorToken = (typeof COLOR_TOKENS)[number];
export type Tokens = Record<ColorToken, string>;

export const DARK_TOKENS: Tokens = {
  bg: '#16191d',
  nav: '#121417',
  raised: '#1c1f24',
  'raised-2': '#23272e',
  input: '#1b1e22',
  hover: '#262b32',
  sel: '#2f353e',
  line: '#34383e',
  'line-2': '#4b5058',
  'line-3': '#5c626f',
  'line-ctl': '#636976',
  fg: '#b4bac5',
  'fg-hi': '#e1e4ea',
  // Meets 4.5:1 on the selected row too (#2f353e), the lowest-contrast surface it sits on.
  'fg-lo': '#969daa',
  muted: '#5c6370',
  accent: '#528bff',
  // The mock's #4d78cc gave white text only 4.31:1; this keeps the hue and meets AA (4.7:1).
  'accent-2': '#4972c2',
  'on-accent': '#ffffff',
  blue: '#61afef',
  green: '#98c379',
  red: '#e06c75',
  yellow: '#e5c07b',
  orange: '#d19a66',
  purple: '#c678dd',
  cyan: '#56b6c2',
  // Editor tabs, the mock's `.tabs` and `.tab`: the row on the nav color, the open tab on the
  // editor's. Strukt's own tabs read these so they match the workbench's tabs beside them.
  'tab-row': '#121417',
  tab: '#121417',
  'tab-hover': '#121417',
  'tab-on': '#16191d',
  'tab-fg': '#969daa',
  'tab-on-fg': '#e1e4ea',
  'tab-on-edge': '#34383e',
};

/** Where each token comes from in a VS Code theme, first match wins. */
export const VSCODE_KEYS: Partial<Record<ColorToken, readonly string[]>> = {
  bg: ['editor.background'],
  nav: ['sideBar.background'],
  'raised-2': ['tab.activeBackground'],
  input: ['input.background'],
  hover: ['list.hoverBackground'],
  sel: ['list.activeSelectionBackground'],
  line: ['editorGroup.border', 'panel.border', 'sideBar.border'],
  'line-2': ['input.border', 'dropdown.border'],
  'line-3': ['widget.border', 'editorWidget.border'],
  fg: ['editor.foreground', 'foreground'],
  'fg-hi': ['tab.activeForeground', 'list.activeSelectionForeground'],
  'fg-lo': ['descriptionForeground'],
  muted: ['editorLineNumber.foreground'],
  accent: ['focusBorder'],
  'accent-2': ['button.background'],
  'on-accent': ['button.foreground'],
  blue: ['terminal.ansiBlue'],
  green: ['terminal.ansiGreen'],
  red: ['errorForeground', 'terminal.ansiRed'],
  yellow: ['terminal.ansiYellow'],
  orange: ['editorWarning.foreground'],
  purple: ['terminal.ansiMagenta'],
  cyan: ['terminal.ansiCyan'],
  'tab-row': ['editorGroupHeader.tabsBackground'],
  tab: ['tab.inactiveBackground'],
  'tab-hover': ['tab.hoverBackground'],
  'tab-on': ['tab.activeBackground'],
  'tab-fg': ['tab.inactiveForeground'],
  'tab-on-fg': ['tab.activeForeground'],
  /** The open tab's bottom edge (some themes draw one); the row's line otherwise. */
  'tab-on-edge': ['tab.activeBorder'],
};

/**
 * Translucent tab colors are laid over the surface beneath them, as the workbench draws them:
 * each token's color sits on the token named here.
 */
export const TAB_UNDERLAY: Partial<Record<ColorToken, ColorToken>> = {
  'tab-row': 'nav',
  tab: 'tab-row',
  'tab-hover': 'tab',
  'tab-on': 'tab-row',
  'tab-fg': 'tab',
  'tab-on-fg': 'tab-on',
  'tab-on-edge': 'tab-on',
};

/**
 * Workbench colors Strukt sets from its own tokens, so every divider the mock draws shows in
 * the editor with the same color as the app's chrome beside it (some themes draw none), and
 * the open tab carries the accent on top, as Strukt's tabs do.
 */
export const WORKBENCH_FROM_TOKENS: Readonly<Record<string, ColorToken>> = {
  'editorGroup.border': 'line',
  'editorGroupHeader.tabsBorder': 'line',
  'tab.border': 'line',
  'sideBar.border': 'line',
  'sideBarSectionHeader.border': 'line',
  'panel.border': 'line',
  'activityBar.border': 'line',
  'statusBar.border': 'line',
  'titleBar.border': 'line',
  'auxiliaryBar.border': 'line',
  'tab.activeBorderTop': 'accent',
  // Rows, hover, selection and focus as Strukt draws them, so the explorer's rows and the
  // app's lists beside the frame light up alike (themes with translucent list colors would
  // otherwise show a different shade on each side).
  'list.hoverBackground': 'hover',
  'list.activeSelectionBackground': 'sel',
  'list.inactiveSelectionBackground': 'sel',
  'list.activeSelectionForeground': 'fg-hi',
  'list.focusOutline': 'accent',
  focusBorder: 'accent',
  'toolbar.hoverBackground': 'hover',
  // Titles as Strukt's panel titles and section headers draw them.
  'sideBarTitle.foreground': 'fg-lo',
  'sideBarSectionHeader.background': 'nav',
  'sideBarSectionHeader.foreground': 'fg',
  'panelTitle.activeForeground': 'fg-hi',
  'panelTitle.inactiveForeground': 'fg-lo',
  'panelTitle.activeBorder': 'accent',
  // Menus, the command palette, hovers and the editor's widgets as Strukt's own popovers, and
  // its fields and buttons as Strukt's, so nothing the workbench opens looks foreign beside
  // the app (themes often draw them in another shade, or with no border).
  'menu.background': 'raised',
  'menu.foreground': 'fg-hi',
  'menu.selectionBackground': 'hover',
  'menu.selectionForeground': 'fg-hi',
  'menu.border': 'line-2',
  'menu.separatorBackground': 'line-2',
  'quickInput.background': 'raised',
  'quickInput.foreground': 'fg',
  'quickInputList.focusBackground': 'sel',
  'quickInputList.focusForeground': 'fg-hi',
  'widget.border': 'line-3',
  'editorWidget.background': 'raised',
  'editorWidget.border': 'line-3',
  'editorHoverWidget.background': 'raised',
  'editorHoverWidget.border': 'line-3',
  'editorSuggestWidget.background': 'raised',
  'editorSuggestWidget.border': 'line-3',
  'input.background': 'input',
  'input.border': 'line-2',
  'dropdown.background': 'raised',
  'dropdown.border': 'line-2',
  'button.background': 'accent-2',
  'button.foreground': 'on-accent',
};

/** Non-color tokens, mirrored in tokens.css. */
export const TYPE_SCALE = {
  label: 11.5,
  meta: 12.5,
  body: 13.5,
  title: 15,
  section: 14,
  display: 26,
} as const;
export const SPACE = [4, 6, 8, 10, 12, 16, 20, 24, 28, 32] as const;
export const RADIUS = { chip: 6, control: 7, menu: 8, card: 12, dialog: 14, pill: 11 } as const;
export const MOTION = { fast: 0.14, base: 0.18, slow: 0.24, ease: 'cubic-bezier(.2,.8,.2,1)' } as const;
