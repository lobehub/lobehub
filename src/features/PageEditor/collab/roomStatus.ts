import type { PageCollabState } from '../store/initialState';
import type { PageCollabBlockedReason, PageCollabStatus } from './provider';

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

/**
 * How a page goes on after its room refused it, when large documents are on;
 * otherwise, and for a deleted page, it stays read-only.
 *
 * A page too large for a room, refused before it joined (or while it rejoins),
 * is edited by one member at a time on its stored body: the room refuses only a
 * page whose edits are all stored. So is a page whose size-blocked room was
 * dropped for its members to trim it alone (`document.leaveBlockedRoom`). A room
 * that filled up after this member joined holds edits the server has not stored:
 * it is dropped through the server, which has the room store them first, and then
 * every member goes on alone (`drop_room`).
 */
export const resolveRoomRefusal = ({
  joined,
  largeDocument,
  reason,
  sizeBlocked = false,
}: {
  joined: boolean;
  largeDocument: boolean;
  reason: PageCollabBlockedReason;
  /** The room was read-only for the size limit when it refused the page. */
  sizeBlocked?: boolean;
}): 'drop_room' | 'read_only' | 'single_writer' => {
  if (reason !== 'too_large' || !largeDocument) return 'read_only';
  if (!joined || sizeBlocked) return 'single_writer';
  return 'drop_room';
};

export interface RoomRefusalTarget extends Pick<RoomStatusTarget, 'getCollab' | 'setCollab'> {
  /**
   * Drops the page's room through the server (`document.leaveBlockedRoom`), so
   * every member edits the stored body alone; this page reopens on it.
   */
  dropRoom: () => void;
  /** Keeps what this member typed and the room never acked, to offer it back. */
  keepOfflineEdits: () => void;
  largeDocument: boolean;
  /** Leaves the room for the session: the page reopens on its stored body. */
  leaveRoom: () => void;
  /**
   * Leaves a dropped size-blocked room for the session, discarding the room's
   * body for the one the server stored ({@link reopenOnStoredBody}).
   */
  reopenOnStoredBody: () => void;
}

/**
 * Applies a room's refusal ({@link resolveRoomRefusal}). A page that leaves the
 * room keeps the edits the room never took (typed offline, before it rejoined,
 * or refused by a full room), except a size-blocked room's: those are the ones
 * the size limit refused, so it reopens on the body the server stored instead.
 */
export const applyRoomRefusal = (reason: PageCollabBlockedReason, target: RoomRefusalTarget) => {
  const collab = target.getCollab();
  const sizeBlocked = !!collab?.sizeBlocked;
  const refusal = resolveRoomRefusal({
    joined: collab?.status === 'synced',
    largeDocument: target.largeDocument,
    reason,
    sizeBlocked,
  });
  if (refusal === 'read_only') {
    target.setCollab({ blocked: reason });
    return;
  }
  if (refusal === 'drop_room') {
    target.keepOfflineEdits();
    target.dropRoom();
    return;
  }
  if (sizeBlocked) {
    target.reopenOnStoredBody();
    return;
  }
  target.keepOfflineEdits();
  target.leaveRoom();
};

/**
 * The room says whether the page is past its plan's size limit, where it takes
 * no edit. With large documents on, the page leaves such a room at once to be
 * trimmed alone, instead of staying read-only until someone asks; the edits it
 * refused go with the room. Otherwise it stays read-only until the room lifts it.
 */
export const applyRoomSizeBlocked = (
  blocked: boolean,
  target: Pick<RoomRefusalTarget, 'dropRoom' | 'largeDocument' | 'setCollab'>,
) => {
  target.setCollab({ sizeBlocked: blocked });
  if (blocked && target.largeDocument) target.dropRoom();
};
