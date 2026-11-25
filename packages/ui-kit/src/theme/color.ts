/** Small color helpers for the theme bridge: parsing, mixing and WCAG contrast. */
export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Reads `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` (alpha is left out); throws on anything else. */
export function parseHex(input: string): Rgb {
  const hex = input.trim().replace(/^#/, '');
  if (![3, 4, 6, 8].includes(hex.length)) throw new Error(`Not a hex color: ${input}`);
  const full =
    hex.length === 3 || hex.length === 4
      ? hex
          .slice(0, 3)
          .split('')
          .map((c) => c + c)
          .join('')
      : hex.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`Not a hex color: ${input}`);
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

export function toHex({ r, g, b }: Rgb): string {
  const c = (n: number) =>
    Math.round(Math.min(255, Math.max(0, n)))
      .toString(16)
      .padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Mixes `a` toward `b` by `amount` (0 keeps a, 1 gives b). */
export function mix(a: string, b: string, amount: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  return toHex({
    r: x.r + (y.r - x.r) * amount,
    g: x.g + (y.g - x.g) * amount,
    b: x.b + (y.b - x.b) * amount,
  });
}

export function luminance(color: string): number {
  const { r, g, b } = parseHex(color);
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

export const isDark = (color: string) => luminance(color) < 0.4;

/** Nudges `fg` away from `bg` until the pair meets `min` contrast (or hits white/black). */
export function ensureContrast(fg: string, bg: string, min: number): string {
  if (contrast(fg, bg) >= min) return fg;
  const target = isDark(bg) ? '#ffffff' : '#000000';
  for (let step = 1; step <= 40; step++) {
    const candidate = mix(fg, target, step / 40);
    if (contrast(candidate, bg) >= min) return candidate;
  }
  return target;
}

/**
 * Mixes `color` toward `toward` (usually the text color) until it meets `min` contrast against
 * every surface in `against`, or reaches `toward`. A color that already meets it is kept.
 */
export function ensureContrastToward(color: string, toward: string, against: string[], min: number): string {
  const meets = (c: string) => against.every((s) => contrast(c, s) >= min);
  if (meets(color)) return color;
  for (let step = 1; step <= 100; step++) {
    const candidate = mix(color, toward, step / 100);
    if (meets(candidate)) return candidate;
  }
  return toward;
}
