import type { ResourceRouteView } from './paths';

interface OpeningItemState {
  currentViewItemId?: string;
  /** The lookup for the URL's item settled without a row (deleted, or no access). */
  isItemMissing: boolean;
  mode: string;
}

/**
 * Whether an item URL is still waiting for its viewer. An item URL claims
 * `currentViewItemId` before the first paint, but a file waits for its row to
 * pick the viewer; the host holds the route skeleton meanwhile instead of
 * flashing the Docs home. Going back clears the id, so the home still renders
 * at once there; a missing item falls back to the home.
 */
export const isOpeningItem = (
  view: ResourceRouteView,
  { currentViewItemId, isItemMissing, mode }: OpeningItemState,
): boolean =>
  (view.kind === 'file' || view.kind === 'page') &&
  mode === 'explorer' &&
  currentViewItemId === view.id &&
  !isItemMissing;
