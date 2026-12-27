'use client';

import type { PropsWithChildren } from 'react';

import { mountedConversationInput } from '@/features/Conversation/ChatInput/mountedInputs';

import { appendToInput } from './appendToInput';
import { type AnnotationTarget, AnnotationTargetContext } from './target';

const addToConversationInput: AnnotationTarget = (text) => {
  const input = mountedConversationInput();
  const lexical = input?.instance.getLexicalEditor();
  if (!input || !lexical) return false;
  appendToInput(lexical, text);
  input.focus();
  return true;
};

/** For a panel that opens beside a conversation: annotations go to that conversation's input. */
export const ConversationAnnotationTarget = ({ children }: PropsWithChildren) => (
  <AnnotationTargetContext value={addToConversationInput}>{children}</AnnotationTargetContext>
);
