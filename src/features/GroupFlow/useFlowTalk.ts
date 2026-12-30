import { MESSAGE_CANCEL_FLAT } from '@lobechat/const';
import type { ConversationContext, GroupFlowStep } from '@lobechat/types';
import { useCallback } from 'react';

import { useChatStore } from '@/store/chat';
import { INPUT_LOADING_OPERATION_TYPES } from '@/store/chat/slices/operation/types';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { fileChatSelectors, useFileStore } from '@/store/file';

const removeStepReferences = (contextKey: string) => {
  const store = useFileStore.getState();
  for (const item of fileChatSelectors.chatContextSelections(contextKey)(store))
    if (item.source === 'flowStep') store.removeChatContextSelection({ contextKey, id: item.id });
};

/** Every button that moves a run or changes the flow says it to the leader, in the conversation. */
export const useFlowTalk = (context: ConversationContext) => {
  const sendMessage = useChatStore((s) => s.sendMessage);
  const cancelOperations = useChatStore((s) => s.cancelOperations);
  const contextKey = messageMapKey(context);

  const say = useCallback(
    (message: string) => sendMessage({ context, message, preserveComposer: true }),
    [context, sendMessage],
  );

  const focusComposer = useCallback(() => {
    useChatStore.getState().mainInputEditor?.focus();
  }, []);

  /** The next message is about this step; shows as a chip in the composer. */
  const refer = useCallback(
    (step: GroupFlowStep, stepNumber: number) => {
      removeStepReferences(contextKey);
      useFileStore.getState().addChatContextSelection({
        contextKey,
        selection: {
          content: `The message is about step ${stepNumber} "${step.title}" (id: ${step.id}) of the flow.`,
          id: `flow-step-${step.id}`,
          preview: step.title,
          source: 'flowStep',
          stepId: step.id,
          stepNumber,
          title: step.title,
          type: 'text',
        },
      });
    },
    [contextKey],
  );

  const clearReference = useCallback(() => removeStepReferences(contextKey), [contextKey]);

  const stop = useCallback(() => {
    const { agentId, groupId, scope, threadId, topicId } = context;
    cancelOperations(
      {
        agentId,
        groupId,
        scope,
        status: 'running',
        threadId,
        topicId,
        type: INPUT_LOADING_OPERATION_TYPES,
      },
      MESSAGE_CANCEL_FLAT,
    );
  }, [cancelOperations, context]);

  return { clearReference, focusComposer, refer, say, stop };
};
