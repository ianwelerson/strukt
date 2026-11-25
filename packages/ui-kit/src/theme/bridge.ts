import { contrast, ensureContrast, ensureContrastToward, isDark, mix } from './color';
import {
  COLOR_TOKENS,
  DARK_TOKENS,
  TAB_UNDERLAY,
  VSCODE_KEYS,
  WORKBENCH_FROM_TOKENS,
  type ColorToken,
  type Tokens,
} from './tokens';

export type VsCodeThemeColors = Readonly<Record<string, string | undefined>>;

/** Minimum contrast each text token must keep against the surfaces it sits on (WCAG AA). */
export const TEXT_CONTRAST: Partial<Record<ColorToken, number>> = { fg: 4.5, 'fg-hi': 4.5, 'fg-lo': 4.5 };
const TEXT_SURFACES: ColorToken[] = ['bg', 'nav', 'raised', 'raised-2', 'hover', 'sel'];

/**
 * Dividers must show. Flat themes give their borders the background's color (contrast near
 * 1), so a border under this contrast against the background is derived instead.
 */
export const MIN_LINE_CONTRAST = 1.1;
/**
 * The contrast each border keeps against every surface it sits on (`LINE_SURFACES`). A border
 * under it is mixed toward the text color until it meets it.
 * `line`: dividers and cards. `line-2`: fields, selects and list frames. `line-3`: dialogs,
 * popovers and a field you point at.
 */
export const LINE_CONTRAST: Readonly<Record<'line' | 'line-2' | 'line-3' | 'line-ctl', number>> = {
  line: 1.4,
  'line-2': 2,
  'line-3': 2.7,
  // WCAG's 3:1 for the parts of a control you need to see to use it.
  'line-ctl': 3,
};
/** The surfaces borders are drawn on: the page, the sidebar, cards and dialogs, fields. */
export const LINE_SURFACES: readonly ColorToken[] = ['bg', 'nav', 'raised', 'input'];
/** The accent marks the open tab and focus: WCAG's 3:1 for interface parts, or derived. */
export const MIN_ACCENT_CONTRAST = 3;
const LINES = ['line', 'line-2', 'line-3', 'line-ctl'] as const;

/** `#rrggbbaa` laid over `under` (`#rrggbb`), as the browser paints it. */
const over = (value: string, under: string) => {
  const alpha = parseInt(value.slice(7, 9), 16) / 255;
  return mix(under, value.slice(0, 7), alpha);
};

const solid = (value: string | undefined) => {
  if (!value) return undefined;
  const hex = value.trim();
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return undefined;
  // Alpha colors can't be placed without knowing what's beneath; ignore them and derive instead.
  if (hex.length === 9 && !hex.toLowerCase().endsWith('ff')) return undefined;
  return hex.slice(0, 7).toLowerCase();
};

/**
 * Turns a VS Code workbench theme into Strukt tokens. Missing colors are derived from the
 * background and foreground; text colors are nudged until they meet AA on every surface.
 */
export function tokensFromVsCodeTheme(colors: VsCodeThemeColors = {}): Tokens {
  const pick = (token: ColorToken, under?: string) => {
    for (const key of VSCODE_KEYS[token] ?? []) {
      const raw = colors[key]?.trim().toLowerCase();
      if (under && raw && /^#[0-9a-f]{8}$/.test(raw)) return over(raw, under);
      const v = solid(raw);
      if (v) return v;
    }
    return undefined;
  };
  const bg = pick('bg') ?? DARK_TOKENS.bg;
  const dark = isDark(bg);
  const fg = pick('fg') ?? (dark ? DARK_TOKENS.fg : '#3b3f46');
  // Move from the background toward the text color: lighter surfaces on dark themes, darker on light ones.
  const lift = (amount: number) => mix(bg, dark ? '#ffffff' : '#000000', amount);
  const sink = (amount: number) => mix(bg, dark ? '#000000' : '#ffffff', amount);
  const sameAsDefaultBg = bg === DARK_TOKENS.bg;

  const derived: Tokens = {
    bg,
    nav: sink(dark ? 0.18 : 0.6),
    raised: lift(0.025),
    'raised-2': lift(0.055),
    input: lift(0.015),
    hover: lift(0.08),
    sel: lift(0.13),
    line: lift(0.045),
    'line-2': lift(0.09),
    'line-3': lift(0.18),
    'line-ctl': lift(0.3),
    fg,
    'fg-hi': mix(fg, dark ? '#ffffff' : '#000000', 0.45),
    'fg-lo': mix(fg, bg, 0.3),
    muted: mix(fg, bg, 0.55),
    accent: dark ? DARK_TOKENS.accent : '#005fb8',
    'accent-2': dark ? DARK_TOKENS['accent-2'] : '#005fb8',
    'on-accent': '#ffffff',
    blue: dark ? DARK_TOKENS.blue : '#0451a5',
    green: dark ? DARK_TOKENS.green : '#388a34',
    red: dark ? DARK_TOKENS.red : '#cd3131',
    yellow: dark ? DARK_TOKENS.yellow : '#9a6700',
    orange: dark ? DARK_TOKENS.orange : '#b35900',
    purple: dark ? DARK_TOKENS.purple : '#8a3ab9',
    cyan: dark ? DARK_TOKENS.cyan : '#0f7b8a',
    'tab-row': '',
    tab: '',
    'tab-hover': '',
    'tab-on': '',
    'tab-fg': '',
    'tab-on-fg': '',
    'tab-on-edge': '',
  };
  const fallback = (token: ColorToken) => (sameAsDefaultBg ? DARK_TOKENS[token] : derived[token]);

  const tokens = {} as Tokens;
  for (const token of COLOR_TOKENS) {
    if (TAB_UNDERLAY[token]) continue;
    tokens[token] = pick(token) ?? fallback(token);
  }
  for (const token of LINES) {
    if (contrast(tokens[token], tokens.bg) < MIN_LINE_CONTRAST) tokens[token] = fallback(token);
    tokens[token] = ensureContrastToward(
      tokens[token],
      tokens.fg,
      LINE_SURFACES.map((s) => tokens[s]),
      LINE_CONTRAST[token as keyof typeof LINE_CONTRAST],
    );
  }
  if (contrast(tokens.accent, tokens.bg) < MIN_ACCENT_CONTRAST) tokens.accent = fallback('accent');
  // Tabs, in the order they sit on each other. Missing ones follow the workbench's own
  // defaults: the row on the nav color, inactive tabs on the row, hover as the tab.
  const tabFallback: Record<string, () => string> = {
    'tab-row': () => (sameAsDefaultBg ? DARK_TOKENS['tab-row'] : tokens.nav),
    tab: () => tokens['tab-row'],
    'tab-hover': () => tokens.tab,
    'tab-on': () => (sameAsDefaultBg ? DARK_TOKENS['tab-on'] : tokens.bg),
    'tab-fg': () => tokens['fg-lo'],
    'tab-on-fg': () => tokens['fg-hi'],
    'tab-on-edge': () => tokens.line,
  };
  for (const [token, under] of Object.entries(TAB_UNDERLAY) as [ColorToken, ColorToken][]) {
    tokens[token] = pick(token, tokens[under]) ?? tabFallback[token]!();
  }
  for (const [token, min] of Object.entries(TEXT_CONTRAST) as [ColorToken, number][]) {
    for (const surface of TEXT_SURFACES) tokens[token] = ensureContrast(tokens[token], tokens[surface], min);
  }
  // Button text: keep the theme's text color and darken (or lighten) the button until it meets AA.
  tokens['accent-2'] = ensureContrast(tokens['accent-2'], tokens['on-accent'], 4.5);
  return tokens;
}

/**
 * The workbench colors that make the editor's dividers and open tab match the app's chrome
 * (`WORKBENCH_FROM_TOKENS`), for `workbench.colorCustomizations`.
 */
export function workbenchColors(tokens: Tokens): Record<string, string> {
  return Object.fromEntries(
    Object.entries(WORKBENCH_FROM_TOKENS).map(([key, token]) => [key, tokens[token]]),
  );
}

/** The lowest contrast a text token reaches across the surfaces it is used on. */
export function worstContrast(tokens: Tokens, text: ColorToken): number {
  return Math.min(...TEXT_SURFACES.map((s) => contrast(tokens[text], tokens[s])));
}

/** Writes tokens as CSS variables on an element (the document root by default). */
export function applyTokens(tokens: Tokens, el: HTMLElement = document.documentElement): void {
  for (const token of COLOR_TOKENS) el.style.setProperty(`--${token}`, tokens[token]);
  el.dataset.theme = isDark(tokens.bg) ? 'dark' : 'light';
}
