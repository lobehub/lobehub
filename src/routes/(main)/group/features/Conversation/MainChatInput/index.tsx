'use client';

import { memo } from 'react';

import { type ActionKeys } from '@/features/ChatInput';
import { ChatInput } from '@/features/Conversation';
import { useChatStore } from '@/store/chat';

import { useGroupMentionItems } from './useGroupMentionItems';

// Input only. A model, tools, device or context window here would belong to the supervisor
// alone, which nothing on the page says. Its model and tools are set in the group profile.
const leftActions: ActionKeys[] = ['groupPlus', 'voiceDictation'];
const rightActions: ActionKeys[] = ['voiceMessage'];
const sendButtonProps = { shape: 'round' } as const;

/**
 * MainChatInput
 *
 * Custom ChatInput implementation for main chat page.
 * Uses ChatInput from @/features/Conversation which handles all send logic
 * including error alerts display.
 * Only adds MessageFromUrl for desktop mode.
 */
const MainChatInput = memo(() => {
  const mentionItems = useGroupMentionItems();

  return (
    <ChatInput
      skipScrollMarginWithList
      leftActions={leftActions}
      mentionItems={mentionItems}
      rightActions={rightActions}
      sendButtonProps={sendButtonProps}
      showControlBar={false}
      onEditorReady={(instance) => {
        // Sync to global ChatStore for compatibility with other features
        useChatStore.setState({ mainInputEditor: instance });
      }}
    />
  );
});

MainChatInput.displayName = 'MainChatInput';

export default MainChatInput;
