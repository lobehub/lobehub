'use client';

import type { PropsWithChildren } from 'react';

import { mountedConversationInput } from '@/features/Conversation/ChatInput/mountedInputs';

import { appendToInput } from './appendToInput';
import { type HandoffTarget, HandoffTargetContext } from './handoffTarget';

const addToConversationInput: HandoffTarget = (text) => {
  const input = mountedConversationInput();
  const lexical = input?.instance.getLexicalEditor();
  if (!input || !lexical) return false;
  appendToInput(lexical, text);
  input.focus();
  return true;
};

/** For a panel that opens beside a conversation: comments go to that conversation's input. */
export const ConversationHandoffTarget = ({ children }: PropsWithChildren) => (
  <HandoffTargetContext value={addToConversationInput}>{children}</HandoffTargetContext>
);
