import type { PageCollabState } from '../store/initialState';
import type { PageCollabStatus } from './provider';

export interface RoomStatusTarget {
  getCollab: () => PageCollabState | undefined;
  setCollab: (next: Partial<PageCollabState>) => void;
  /** Starts waiting for the room's body to fill the editor, then marks it ready. */
  waitForBody: () => void;
}

/**
 * A room status, as the page shows it. Until the first sync the page reads
 * "connecting"; a drop only shows once the page was live, while a failure always does.
 *
 * A page the room refused (too large, deleted) before its body arrived keeps its
 * stored body: it is read-only either way, and the room's copy of a page that size
 * would only be built a second time.
 */
export const applyRoomStatus = (status: PageCollabStatus, target: RoomStatusTarget) => {
  const current = target.getCollab()?.status;
  if (status === 'synced' || status === 'error' || current === 'synced' || current === 'error') {
    target.setCollab({ status });
  }
  if (status !== 'synced') return;
  const collab = target.getCollab();
  if (collab?.blocked && !collab.bodyReady) return;
  target.waitForBody();
};
