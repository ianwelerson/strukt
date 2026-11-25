import { VSCODE_KEYS } from '@strukt/ui-kit/tokens';

/** Every workbench color the app's tokens read (see `VSCODE_KEYS` in @strukt/ui-kit). */
export const THEME_KEYS: readonly string[] = [...new Set(Object.values(VSCODE_KEYS).flat())];

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0 to 1 */
  a: number;
}

const hex2 = (n: number) =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, '0');

/** `#rrggbb`, or `#rrggbbaa` when the color is translucent. */
export function toHex({ r, g, b, a }: Rgba): string {
  const base = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  return a >= 1 ? base : `${base}${hex2(a * 255)}`;
}

/** Reads the colors the app needs from the active workbench theme. */
export function themeColors(getColor: (key: string) => Rgba | undefined): Record<string, string> {
  const colors: Record<string, string> = {};
  for (const key of THEME_KEYS) {
    const color = getColor(key);
    if (color) colors[key] = toHex(color);
  }
  return colors;
}

/** What the frame tells its host whenever the color theme or the editor font changes. */
export interface ThemeMessage {
  type: 'strukt-editor-theme';
  colors: Record<string, string>;
  /** `editor.fontFamily`, for code shown in the app. */
  codeFont?: string;
  /** The theme's name as `workbench.colorTheme` holds it. */
  name?: string;
}
