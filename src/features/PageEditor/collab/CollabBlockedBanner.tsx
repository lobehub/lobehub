'use client';

import { type CSSProperties, memo } from 'react';
import { useTranslation } from 'react-i18next';

import { NoticeAlert } from '@/components/NoticeAlert';
import { useServerConfigStore } from '@/store/serverConfig';
import { serverConfigSelectors } from '@/store/serverConfig/selectors';

import { usePageEditorStore } from '../store';
import LeaveRoomButton from './LeaveRoomButton';
import { useRoomFallback } from './roomFallback';

// The page pins it with the size banner, in one slot.
const BANNER_STYLE: CSSProperties = { marginBlock: 8 };

const NOTICE = {
  deleted: {
    description: 'pageEditor.collab.deleted.description',
    title: 'pageEditor.collab.deleted.title',
    type: 'warning',
  },
  single_writer: {
    description: 'pageEditor.collab.singleWriter.description',
    title: 'pageEditor.collab.singleWriter.title',
    type: 'info',
  },
  near_full: {
    description: 'pageEditor.collab.nearFull.description',
    title: 'pageEditor.collab.nearFull.title',
    type: 'warning',
  },
  too_large: {
    description: 'pageEditor.collab.tooLarge.description',
    title: 'pageEditor.collab.tooLarge.title',
    type: 'error',
  },
} as const;

const CollabBlockedBanner = memo(() => {
  const { t } = useTranslation('file');
  const largeDocument = useServerConfigStore(serverConfigSelectors.enableLargeDocument);
  const documentId = usePageEditorStore((s) => s.documentId);
  const singleWriter = useRoomFallback(documentId) === 'too_large';
  const leavingRoom = usePageEditorStore((s) => !!s.collab?.leavingRoom);
  const roomNotice = usePageEditorStore((s) => {
    if (s.collab?.blocked) return s.collab.blocked;
    return s.collab?.capacity === 'near_full' ? 'near_full' : undefined;
  });
  // A page that outgrew its room is on its way to single-writer editing.
  const notice = singleWriter || leavingRoom ? 'single_writer' : roomNotice;
  if (!notice) return null;

  // Only a full room that could not be left shows this with large documents on.
  const canLeave = notice === 'too_large' && largeDocument && !!documentId;

  return (
    <NoticeAlert
      showIcon
      key={notice}
      style={BANNER_STYLE}
      title={t(canLeave ? 'pageEditor.collab.tooLarge.leaveTitle' : NOTICE[notice].title)}
      type={NOTICE[notice].type}
      action={
        canLeave ? (
          <LeaveRoomButton
            documentId={documentId}
            label={t('pageEditor.collab.tooLarge.leaveRoom')}
          />
        ) : undefined
      }
      description={t(
        canLeave ? 'pageEditor.collab.tooLarge.leaveDescription' : NOTICE[notice].description,
      )}
    />
  );
});

CollabBlockedBanner.displayName = 'CollabBlockedBanner';

export default CollabBlockedBanner;
