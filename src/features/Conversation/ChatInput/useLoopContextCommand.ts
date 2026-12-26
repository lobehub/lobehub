import type { ConversationContext } from '@lobechat/types';
import { useCallback, useState } from 'react';

import type { SendButtonHandler } from '@/features/ChatInput/store/initialState';
import { useLoopBinding } from '@/hooks/useLoopBinding';
import { useChatStore } from '@/store/chat';

import { isContextCommand } from './loopContext';
import { loopForTopic } from './loopRun';

export const useLoopContextCommand = (context: ConversationContext, key: string) => {
  const { agentId, agentShareId, topicId } = context;
  const go = useLoopBinding(agentId, topicId);
  const connected = useChatStore((state) => !!loopForTopic(state, topicId, context.threadId));
  const enabled = !!agentId && !agentShareId && (connected || go);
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
