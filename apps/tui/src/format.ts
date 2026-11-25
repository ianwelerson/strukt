/** Any procedure result as short indented lines: `key: value`, lists with dashes. */
export function formatValue(value: unknown, indent = ''): string[] {
  if (value === null || value === undefined) return [`${indent}—`];
  if (typeof value !== 'object') return [`${indent}${String(value)}`];
  if (Array.isArray(value)) {
    if (!value.length) return [`${indent}(none)`];
    return value.flatMap((item) => {
      const [first = '', ...rest] = formatValue(item, `${indent}  `);
      return [`${indent}- ${first.trimStart()}`, ...rest];
    });
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (!entries.length) return [`${indent}(empty)`];
  return entries.flatMap(([key, v]) => {
    if (v !== null && typeof v === 'object' && (Array.isArray(v) ? v.length : Object.keys(v).length))
      return [`${indent}${key}:`, ...formatValue(v, `${indent}  `)];
    return [`${indent}${key}: ${formatValue(v)[0]!.trimStart()}`];
  });
}

/** Cuts text to one line of at most `width` characters. */
export function clip(text: string, width: number): string {
  const line = text.replace(/\s+/g, ' ');
  return line.length > width ? `${line.slice(0, Math.max(0, width - 1))}…` : line;
}
