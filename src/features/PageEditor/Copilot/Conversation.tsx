import { isChatGroupSessionId } from '@lobechat/types';
import { Flexbox } from '@lobehub/ui';
import { memo, useCallback, useMemo } from 'react';

import DragUploadZone, { useUploadFiles } from '@/components/DragUploadZone';
import { actionMap } from '@/features/ChatInput/ActionBar/config';
import { ActionBarContext } from '@/features/ChatInput/ActionBar/context';
import {
  COMPACT_ACTION_BAR_CONTEXT,
  COMPACT_ACTION_BAR_STYLE,
  COMPACT_SEND_BUTTON_PROPS,
} from '@/features/ChatInput/compactPreset';
import {
  ChatInput,
  ChatList,
  conversationSelectors,
  useConversationStore,
} from '@/features/Conversation';
import { useEffectiveConversationModelConfig } from '@/features/Conversation/store/utils/effectiveModel';
import { useAgentStore } from '@/store/agent';

import { usePageLockedByOther } from '../usePageLockedByOther';
import AgentSelectorAction from './AgentSelector/AgentSelectorAction';
import CopilotModelSelect from './CopilotModelSelect';
import PageAgentUnavailableAlert from './PageAgentUnavailableAlert';
import CopilotToolbar from './Toolbar';
import Welcome from './Welcome';

const Search = actionMap['search'];

const EMPTY_LEFT_ACTIONS: [] = [];

const Conversation = memo(() => {
  const [setActiveAgentId, useFetchAgentConfig] = useAgentStore((s) => [
    s.setActiveAgentId,
    s.useFetchAgentConfig,
  ]);
  const currentAgentId = useConversationStore(conversationSelectors.agentId);

  useFetchAgentConfig(true, currentAgentId);

  // Files are gated on the model the conversation runs on, as the selector shows it.
  const { model, provider } = useEffectiveConversationModelConfig(
    useConversationStore((s) => s.context),
  );
  const composerKey = useConversationStore(conversationSelectors.composerKey);
  const { handleUploadFiles } = useUploadFiles({
    agentId: currentAgentId,
    contextKey: composerKey,
    model,
    provider,
  });

  const handleAgentChange = useCallback(
    (id: string) => {
      if (!id || id === currentAgentId || isChatGroupSessionId(id)) return;
      setActiveAgentId(id);
    },
    [currentAgentId, setActiveAgentId],
  );

  const leftContent = useMemo(
    () => (
      <ActionBarContext value={COMPACT_ACTION_BAR_CONTEXT}>
        <Flexbox horizontal align={'center'} gap={2}>
          <AgentSelectorAction onAgentChange={handleAgentChange} />
          <Search />
        </Flexbox>
      </ActionBarContext>
    ),
    [handleAgentChange],
  );

  const modelSelector = useMemo(() => <CopilotModelSelect />, []);

  // Another member holds the page edit lock → the agent's edits can't be saved,
  // so block sending until the lock clears. The body LockedAlert explains why.
  const lockedByOther = usePageLockedByOther();

  return (
    <DragUploadZone
      style={{ flex: 1, height: '100%', minWidth: 300 }}
      onUploadFiles={handleUploadFiles}
    >
      <Flexbox flex={1} height={'100%'}>
        <CopilotToolbar />
        <Flexbox flex={1} style={{ overflow: 'hidden' }}>
          <ChatList welcome={<Welcome />} />
        </Flexbox>
        <PageAgentUnavailableAlert />
        <ChatInput
          actionBarStyle={COMPACT_ACTION_BAR_STYLE}
          allowExpand={false}
          disableSend={lockedByOther}
          leftActions={EMPTY_LEFT_ACTIONS}
          leftContent={leftContent}
          sendAreaPrefix={modelSelector}
          sendButtonProps={COMPACT_SEND_BUTTON_PROPS}
          showControlBar={false}
        />
      </Flexbox>
    </DragUploadZone>
  );
});

export default Conversation;
