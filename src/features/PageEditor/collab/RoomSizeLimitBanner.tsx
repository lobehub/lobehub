'use client';

import { Button, toast } from '@lobehub/ui';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import SizeLimitBanner from '@/features/EditorCanvas/SizeLimitBanner';
import { useServerConfigStore } from '@/store/serverConfig';
import { serverConfigSelectors } from '@/store/serverConfig/selectors';

import { usePageEditorStore, useStoreApi } from '../store';
import { leaveBlockedRoom } from './leaveBlockedRoom';

const LeaveBlockedRoomButton = memo<{ documentId: string }>(({ documentId }) => {
  const { t } = useTranslation('file');
  const storeApi = useStoreApi();
  const [leaving, setLeaving] = useState(false);

  const leave = async () => {
    setLeaving(true);
    try {
      const { dropped, size } = await leaveBlockedRoom(documentId);
      // Still in the room: it is writable again.
      if (!dropped && size && size.state !== 'blocked') {
        const { collab } = storeApi.getState();
        if (collab) storeApi.setState({ collab: { ...collab, sizeBlocked: false } });
      }
    } catch (error) {
      console.error('[page-collab] leaving the blocked room failed', error);
      toast.error(t('pageEditor.sizeLimit.blocked.leaveRoomFailed'));
    } finally {
      setLeaving(false);
    }
  };

  return (
    <Button loading={leaving} size={'small'} type={'primary'} onClick={leave}>
      {t('pageEditor.sizeLimit.blocked.leaveRoom')}
    </Button>
  );
});

LeaveBlockedRoomButton.displayName = 'LeaveBlockedRoomButton';

/**
 * The page's size banner. In a room the size limit made read-only, it offers
 * leaving the room to trim the page alone when large documents are on (the
 * single-writer fallback needs them).
 */
const RoomSizeLimitBanner = memo<{ documentId?: string }>(({ documentId }) => {
  const largeDocument = useServerConfigStore(serverConfigSelectors.enableLargeDocument);
  const inRoom = usePageEditorStore((s) => !!s.collab);

  return (
    <SizeLimitBanner
      sticky
      documentId={documentId}
      roomAction={
        documentId && inRoom && largeDocument ? (
          <LeaveBlockedRoomButton documentId={documentId} />
        ) : undefined
      }
    />
  );
});

RoomSizeLimitBanner.displayName = 'RoomSizeLimitBanner';

export default RoomSizeLimitBanner;
