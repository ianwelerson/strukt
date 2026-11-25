/** Ranks products by how many query words their title contains. */
export function rank(titles: string[], query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const score = (t: string) => words.filter((w) => t.toLowerCase().includes(w)).length;
  return [...titles].sort((a, b) => score(b) - score(a));
}
