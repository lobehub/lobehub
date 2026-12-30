'use client';

import { memo } from 'react';

import { type ActionKeys } from '@/features/ChatInput';
import { ChatInput } from '@/features/Conversation';
import { useChatStore } from '@/store/chat';
import { isMobileSurface } from '@/utils/mobileSurface';

import { useGroupMentionItems } from './useGroupMentionItems';

const leftActions: ActionKeys[] = [
  'search',
  'memory',
  'fileUpload',
  'tools',
  'voiceDictation',
  '---',
  ['typo', 'params', 'clear'],
];

// A phone keeps them behind one "+" like the single chat, so the input row stays short.
const mobileLeftActions: ActionKeys[] = ['plus', 'voiceDictation'];

const rightActions: ActionKeys[] = ['model', 'voiceMessage', 'contextWindow'];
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
      leftActions={isMobileSurface() ? mobileLeftActions : leftActions}
      mentionItems={mentionItems}
      rightActions={rightActions}
      sendButtonProps={sendButtonProps}
      onEditorReady={(instance) => {
        // Sync to global ChatStore for compatibility with other features
        useChatStore.setState({ mainInputEditor: instance });
      }}
    />
  );
});

MainChatInput.displayName = 'MainChatInput';

export default MainChatInput;
