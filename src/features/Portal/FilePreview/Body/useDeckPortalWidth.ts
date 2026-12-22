import { useEffect } from 'react';

import { CHAT_PORTAL_WIDE_WIDTH } from '@/const/layoutTokens';
import { PortalViewType } from '@/store/chat/slices/portal/initialState';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import { portalWidthStorageKey } from '../../portalWidth';

/**
 * Editing a slide needs more than the default reading column. The panel opens
 * wide the first time; a width the user has dragged to is left alone.
 */
export const useDeckPortalWidth = (enabled: boolean) => {
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);
  const key = portalWidthStorageKey(PortalViewType.FilePreview);
  const remembered = useGlobalStore((s) => systemStatusSelectors.portalWidths(s)?.[key]);

  useEffect(() => {
    if (enabled && !remembered) {
      updateSystemStatus({ portalWidths: { [key]: CHAT_PORTAL_WIDE_WIDTH } });
    }
  }, [enabled, key, remembered, updateSystemStatus]);
};
