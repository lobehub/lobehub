import { SlidesApiName, SlidesIdentifier } from '@lobechat/builtin-tool-slides';
import type { UIChatMessage } from '@lobechat/types';

import { useChatStore } from '@/store/chat';
import { dbMessageSelectors } from '@/store/chat/slices/message/selectors';

/** How many times the agent changed a deck in this conversation. */
export const countDeckEdits = (messages: UIChatMessage[]) =>
  messages.filter(
    ({ plugin, pluginState, role }) =>
      role === 'tool' &&
      plugin?.identifier === SlidesIdentifier &&
      plugin.apiName === SlidesApiName.editSlides &&
      !!pluginState?.fileId,
  ).length;

export const useAgentDeckRevision = () =>
  useChatStore((s) => countDeckEdits(dbMessageSelectors.activeDbMessages(s)));
