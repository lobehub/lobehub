import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';

import DragUploadZone, { useUploadFiles } from '@/components/DragUploadZone';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import ConversationArea from './ConversationArea';
import ChatHeader from './Header';
import { useGroupContext } from './useGroupContext';

const ChatConversation = memo(() => {
  // Get current agent's model info for vision support check
  const agentId = useAgentStore((s) => s.activeAgentId || '');
  const model = useAgentStore(agentSelectors.currentAgentModel);
  const provider = useAgentStore(agentSelectors.currentAgentModelProvider);
  // Same key as the group composer's draft, so dropped files land in it.
  const composerKey = messageMapKey(useGroupContext());
  const { handleUploadFiles } = useUploadFiles({
    agentId,
    contextKey: composerKey,
    model,
    provider,
  });

  return (
    <DragUploadZone
      style={{ height: '100%', minWidth: 0, width: '100%' }}
      onUploadFiles={handleUploadFiles}
    >
      <Flexbox height={'100%'} style={{ overflow: 'hidden', position: 'relative' }} width={'100%'}>
        <ChatHeader />
        <ConversationArea />
      </Flexbox>
    </DragUploadZone>
  );
});

ChatConversation.displayName = 'ChatConversation';

export default ChatConversation;
