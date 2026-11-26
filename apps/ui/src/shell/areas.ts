/**
 * F6 and ⇧F6 move between the window's areas (Window v3, ADR 0069): the title row, the sidebar,
 * the bar, the space's row, the content, the side panel and the status bar. Areas mark themselves with
 * `data-area`; one that isn't on screen is skipped.
 */
export const AREAS = ['title', 'sidebar', 'bar', 'row', 'content', 'panel', 'status'] as const;
export type Area = (typeof AREAS)[number];

const TABBABLE =
  'button:not([disabled]):not([tabindex="-1"]), a[href], input:not([disabled]), select, textarea, [tabindex="0"]';

/** The area that holds an element: the closest marked one. */
export function areaOf(el: Element | null): Area | null {
  const host = el?.closest('[data-area]');
  const a = host?.getAttribute('data-area');
  return (AREAS as readonly string[]).includes(a ?? '') ? (a as Area) : null;
}

function present(root: ParentNode): { area: Area; el: HTMLElement }[] {
  return AREAS.flatMap((area) => {
    const el = root.querySelector<HTMLElement>(`[data-area="${area}"]`);
    return el ? [{ area, el }] : [];
  });
}

/** The first thing to focus in an area: its first control, else the area itself. */
function firstIn(el: HTMLElement): HTMLElement {
  // The content holds the bar, the row and the panel: skip what belongs to them.
  const pick = [...el.querySelectorAll<HTMLElement>(TABBABLE)].find((x) => x.closest('[data-area]') === el);
  if (pick) return pick;
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
  return el;
}

/** Moves focus to the next (or previous) area. Returns the area it moved to. */
export function cycleArea(dir: 1 | -1, root: Document = document): Area | null {
  const list = present(root);
  if (!list.length) return null;
  const now = areaOf(root.activeElement);
  const at = list.findIndex((x) => x.area === now);
  const next = list[(at + dir + list.length) % list.length]!;
  // From nowhere, F6 starts at the first area and ⇧F6 at the last.
  const to = at < 0 ? list[dir === 1 ? 0 : list.length - 1]! : next;
  firstIn(to.el).focus();
  return to.area;
}
