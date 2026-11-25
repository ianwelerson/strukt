import type { Route, ViewId } from '../store';

const VIEWS: readonly ViewId[] = ['home', 'work', 'reviews', 'activity', 'skills', 'mcp', 'settings', 'help'];

/**
 * The screen a notification's route opens: a view (`activity`), a space (`space/spc_1`) or a
 * project (`project/prj_1`). `inbox` is Needs you, on Home. Null for a route it doesn't know.
 */
export function routeFromNotification(route: string): Route | null {
  const [head, id, ...rest] = route.split('/');
  if (rest.length || !head) return null;
  if (id) {
    if (head === 'space') return { space: id };
    if (head === 'project') return { project: id };
    return null;
  }
  if (head === 'inbox') return { view: 'home' };
  return (VIEWS as readonly string[]).includes(head) ? { view: head as ViewId } : null;
}
