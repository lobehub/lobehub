'use client';

import { Button } from '@lobehub/ui';
import { memo } from 'react';

import { usePageEditorStore, useStoreApi } from '../store';
import type { PageCollabState } from '../store/initialState';
import { dropOutgrownRoom } from './dropOutgrownRoom';

/**
 * Leaves a room the page outgrew for single-writer editing, when leaving on its
 * own failed or the page is past its plan's limit ({@link dropOutgrownRoom}).
 */
const LeaveRoomButton = memo<{ documentId: string; label: string }>(({ documentId, label }) => {
  const storeApi = useStoreApi();
  const leaving = usePageEditorStore((s) => !!s.collab?.leavingRoom);

  const leave = () =>
    void dropOutgrownRoom(documentId, {
      getCollab: () => storeApi.getState().collab,
      setCollab: (next: Partial<PageCollabState>) =>
        storeApi.setState((state) =>
          state.collab ? { collab: { ...state.collab, ...next } } : {},
        ),
    });

  return (
    <Button loading={leaving} size={'small'} type={'primary'} onClick={leave}>
      {label}
    </Button>
  );
});

LeaveRoomButton.displayName = 'LeaveRoomButton';

export default LeaveRoomButton;
