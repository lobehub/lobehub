import { afterEach, describe, expect, it } from 'vitest';

import type { ChatInputEditor } from '@/features/ChatInput';
import { useChatStore } from '@/store/chat';

import { mountedConversationInput, registerConversationInput } from './mountedInputs';

const input = () => ({ instance: {} }) as ChatInputEditor;
const cleanups: (() => void)[] = [];
const mount = (editor: ChatInputEditor) => {
  const unmount = registerConversationInput(editor);
  cleanups.push(unmount);
  useChatStore.setState({ mainInputEditor: editor });
  return unmount;
};

describe('mountedConversationInput', () => {
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    useChatStore.setState({ mainInputEditor: null });
  });

  it('falls back to the conversation once the thread that took over has closed', () => {
    const main = input();
    const thread = input();
    mount(main);
    const closeThread = mount(thread);
    expect(mountedConversationInput()).toBe(thread);

    closeThread();
    // The store still holds the closed thread's input.
    expect(useChatStore.getState().mainInputEditor).toBe(thread);
    expect(mountedConversationInput()).toBe(main);
  });

  it('is empty without a conversation, whatever input the store last saw', () => {
    useChatStore.setState({ mainInputEditor: input() });
    expect(mountedConversationInput()).toBeUndefined();
  });
});
