import type { ConversationContext } from '@lobechat/types';
import { useCallback, useState } from 'react';

import type { SendButtonHandler } from '@/features/ChatInput/store/initialState';
import { routesThroughGo } from '@/helpers/gatewayMode';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

import { isContextCommand } from './loopContext';
import { loopForTopic } from './loopRun';

export const useLoopContextCommand = (context: ConversationContext, key: string) => {
  const { agentId, agentShareId, topicId } = context;
  const harness = useChatStore((state) =>
    topicId ? topicSelectors.getTopicById(topicId)(state)?.metadata?.harness : undefined,
  );
  const connected = useChatStore((state) => !!loopForTopic(state, topicId, context.threadId));
  const initial = useAgentStore((state) =>
    !topicId && agentId ? state.agentMap[agentId]?.chatConfig?.newTopicHarness : undefined,
  );
  const enabled =
    !!agentId && !agentShareId && (connected || routesThroughGo(topicId, harness, initial));
  const [openKey, setOpenKey] = useState<string>();
  const open = useCallback(() => setOpenKey(key), [key]);
  const close = useCallback(() => setOpenKey(undefined), []);
  const intercept = useCallback(
    ({ getMarkdownContent, clearContent }: Parameters<SendButtonHandler>[0]) => {
      if (!enabled || !isContextCommand(getMarkdownContent())) return false;
      // Do not consume attachment selections, schedules or queued messages.
      clearContent();
      open();
      return true;
    },
    [enabled, open],
  );
  return {
    close,
    intercept,
    open: enabled ? open : undefined,
    visible: enabled && openKey === key,
  };
};
