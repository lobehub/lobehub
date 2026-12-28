import { toast } from '@lobehub/ui';
import { t } from 'i18next';

import type { PageCollabState } from '../store/initialState';
import { leaveBlockedRoom } from './leaveBlockedRoom';
import { takeOfflineEdits } from './offlineEdits';

export interface DropOutgrownRoomTarget {
  getCollab: () => PageCollabState | undefined;
  setCollab: (next: Partial<PageCollabState>) => void;
}

/**
 * Takes the page out of a room it outgrew (full for the room, or past its plan's
 * size limit) without anyone asking: the server has the room store what it holds
 * and drop it, and every member goes on alone on the stored body. Read-only only
 * while that runs. A room that turns out not to be blocked stays, writable; one
 * that could not be dropped leaves the page read-only, with the notice offering
 * to try again.
 */
export const dropOutgrownRoom = (documentId: string, target: DropOutgrownRoomTarget) => {
  if (target.getCollab()?.leavingRoom) return;
  target.setCollab({ leavingRoom: true });

  return leaveBlockedRoom(documentId).then(
    ({ dropped }) => {
      if (dropped) return;
      // What it refused is still pending in the room, which takes edits again.
      takeOfflineEdits(documentId);
      target.setCollab({ blocked: undefined, leavingRoom: false, sizeBlocked: false });
    },
    (error: unknown) => {
      console.error('[page-collab] leaving the room the page outgrew failed', error);
      // A page past its plan's limit keeps that notice; a full room shows its own.
      target.setCollab(
        target.getCollab()?.sizeBlocked
          ? { leavingRoom: false }
          : { blocked: 'too_large', leavingRoom: false },
      );
      toast.error(t('pageEditor.sizeLimit.blocked.leaveRoomFailed', { ns: 'file' }));
    },
  );
};
