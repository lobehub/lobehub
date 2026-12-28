'use client';

import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import SizeLimitBanner from '@/features/EditorCanvas/SizeLimitBanner';
import { useServerConfigStore } from '@/store/serverConfig';
import { serverConfigSelectors } from '@/store/serverConfig/selectors';

import { usePageEditorStore } from '../store';
import LeaveRoomButton from './LeaveRoomButton';

/**
 * The page's size banner. A page past its plan's limit leaves its room on its
 * own when large documents are on (the single-writer fallback needs them); the
 * banner offers it again in case that failed.
 */
const RoomSizeLimitBanner = memo<{ documentId?: string }>(({ documentId }) => {
  const { t } = useTranslation('file');
  const largeDocument = useServerConfigStore(serverConfigSelectors.enableLargeDocument);
  const inRoom = usePageEditorStore((s) => !!s.collab);

  return (
    <SizeLimitBanner
      documentId={documentId}
      roomAction={
        documentId && inRoom && largeDocument ? (
          <LeaveRoomButton
            documentId={documentId}
            label={t('pageEditor.sizeLimit.blocked.leaveRoom')}
          />
        ) : undefined
      }
    />
  );
});

RoomSizeLimitBanner.displayName = 'RoomSizeLimitBanner';

export default RoomSizeLimitBanner;
