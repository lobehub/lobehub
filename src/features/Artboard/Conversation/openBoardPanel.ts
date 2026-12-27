import { useChatStore } from '@/store/chat';
import { useGlobalStore } from '@/store/global';
import { artboardTabKey } from '@/store/global/initialState';

import { isArtboardEnabled } from '../useArtboardFeature';

// A group chat has no working sidebar; it docks side content in its portal.
const inGroupChat = () => /\/group\/[^/]+/.test(window.location.pathname);

export const openBoardPanel = (artboardId: string) => {
  if (!isArtboardEnabled()) return;
  if (inGroupChat()) return useChatStore.getState().openArtboardView(artboardId);
  useGlobalStore.getState().openWorkingSidebar(artboardTabKey(artboardId));
};
