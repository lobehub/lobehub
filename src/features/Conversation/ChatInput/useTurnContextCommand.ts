import type { ConversationContext } from '@lobechat/types';
import { useCallback, useState } from 'react';

import type { SendButtonHandler } from '@/features/ChatInput/store/initialState';
import { useTurnBinding } from '@/hooks/useTurnBinding';
import { useChatStore } from '@/store/chat';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

import { isContextCommand } from './turnContext';
import { turnForTopic } from './turnRun';

export const useTurnContextCommand = (context: ConversationContext, key: string) => {
  const { agentId, agentShareId, topicId } = context;
  const go = useTurnBinding(agentId, topicId);
  const connected = useChatStore((state) => !!turnForTopic(state, topicId, context.threadId));
  const lab = useUserStore(labPreferSelectors.showContextUsage);
  const enabled = lab && !!agentId && !agentShareId && (connected || go);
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
