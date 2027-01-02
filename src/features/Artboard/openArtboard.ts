// The Share build stubs this specifier; a relative path would bypass the stub.
import { openArtboardFullscreen } from '@/features/Artboard/Gallery/loader';
import { artboardService } from '@/services/artboard';
import { useChatStore } from '@/store/chat';

import { openBoardPanel } from './Conversation/openBoardPanel';
import { mutateArtboard } from './data/useArtboard';
import { loadArtboardTool } from './loadArtboardTool';
import { artboardActions } from './store';
import { isArtboardEnabled } from './useArtboardFeature';

export const artboardOpensInPanel = (pathname: string, topicId: string | null | undefined) =>
  !!topicId && pathname.split('/').includes(topicId);

// Every conversation route ends in its topic id (`/agent/:aid/:topicId`,
// `/project/:pid/topic/:topicId`, …); `artboardOpensInPanel` matches it, so
// no route shape is assumed here.
const conversationTopicOf = async (artboardId: string) => {
  try {
    const view = await artboardService.get(artboardId);
    void mutateArtboard(artboardId, view);
    return view.artboard.topicId;
  } catch {
    return null;
  }
};

interface OpenArtboardOptions {
  /** Open the artboard at this board instead of showing the whole page. */
  boardId?: string;
  /**
   * The surface renders portal views beside itself (a Channel, any agent
   * conversation): a board from elsewhere opens there instead of covering the
   * whole window.
   */
  portal?: boolean;
}

export const openArtboard = async (
  artboardId: string,
  { boardId, portal }: OpenArtboardOptions = {},
) => {
  if (!isArtboardEnabled()) return;
  const topicId = await conversationTopicOf(artboardId);
  if (boardId) artboardActions.requestBoard(artboardId, boardId);
  if (artboardOpensInPanel(window.location.pathname, topicId)) {
    await loadArtboardTool();
    openBoardPanel(artboardId);
    return;
  }
  if (portal) return useChatStore.getState().openArtboardView(artboardId);
  return openArtboardFullscreen(artboardId);
};
