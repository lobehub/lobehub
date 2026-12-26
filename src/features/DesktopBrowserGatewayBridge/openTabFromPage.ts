import type { BrowserSidebarOpenTabRequest } from '@lobechat/electron-client-ipc';

import { handleOpenTabRequest } from '@/services/electron/browserTabs';
import { useChatStore } from '@/store/chat';
import { useGlobalStore } from '@/store/global';

/**
 * A page asked for a new window: it becomes a tab of the same conversation,
 * brought into view only when that conversation is on screen once the tab
 * exists — the user may have switched conversations while it was created.
 */
export const openTabFromPage = async (request: BrowserSidebarOpenTabRequest) => {
  try {
    const tabKey = await handleOpenTabRequest(request, {
      getActiveBaseSessionId: () => {
        const { activeTopicId } = useChatStore.getState();
        return activeTopicId ? `topic:${activeTopicId}` : undefined;
      },
    });
    if (tabKey) useGlobalStore.getState().openWorkingSidebar(tabKey);
  } catch (error) {
    console.error('[BrowserSidebar] Failed to open a new tab:', error);
  }
};
