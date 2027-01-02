import type { ChatInputEditor } from '@/features/ChatInput';
import { useChatStore } from '@/store/chat';

const mounted = new Set<ChatInputEditor>();

/** Records a conversation input for as long as it is mounted; returns its removal. */
export const registerConversationInput = (input: ChatInputEditor) => {
  mounted.add(input);
  return () => {
    mounted.delete(input);
  };
};

/**
 * The input of the conversation on screen. `mainInputEditor` alone is not enough: a thread's input
 * takes it over and is still in it after the thread closes, and text put there would be lost.
 */
export const mountedConversationInput = (): ChatInputEditor | undefined => {
  const main = useChatStore.getState().mainInputEditor;
  const inputs = [...mounted];
  return inputs.find((input) => input.instance === main?.instance) ?? inputs.at(-1);
};
