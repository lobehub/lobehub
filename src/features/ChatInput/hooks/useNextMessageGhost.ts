import type { IEditor } from '@lobehub/editor';
import { $getRoot } from 'lexical';
import { type RefObject, useCallback, useEffect } from 'react';

import { useNextMessageSuggestionAvailable } from '@/hooks/useNextMessageSuggestionAvailable';
import { useChatStore } from '@/store/chat';
import { useNextMessageSuggestionStore } from '@/store/nextMessageSuggestion';
import { useUserStore } from '@/store/user';
import { systemAgentSelectors } from '@/store/user/selectors';

import { useChatInputStore } from '../store';
import { shouldIgnoreInputHistoryKeyDown } from './useChatInputHistory';

interface UseNextMessageGhostOptions {
  editor?: IEditor;
  isComposingRef: RefObject<boolean>;
  isEmpty: boolean;
}

/**
 * The predicted next message as grey text in the empty input. Tab fills it in
 * for the user to check and send, Escape closes it, and any input of the user's
 * own removes it for this reply.
 */
export const useNextMessageGhost = ({
  editor,
  isComposingRef,
  isEmpty,
}: UseNextMessageGhostOptions) => {
  const conversationKey = useChatInputStore((s) => s.draftKey);
  const available = useNextMessageSuggestionAvailable();
  const switchedOn = useUserStore((s) => !!systemAgentSelectors.nextMessageSuggestion(s).enabled);
  const enabled = available && switchedOn;
  const suggestion = useNextMessageSuggestionStore((s) =>
    conversationKey ? s.suggestions[conversationKey] : undefined,
  );
  // A message sent elsewhere (another device, the queue) moves the conversation on.
  const isCurrent = useChatStore(
    (s) =>
      !!conversationKey &&
      !!suggestion &&
      s.dbMessagesMap[conversationKey]?.findLast(({ role }) => role === 'user')?.id ===
        suggestion.turnId,
  );
  const text = enabled && isCurrent && isEmpty ? suggestion?.text : undefined;

  useEffect(() => {
    if (!conversationKey) return;
    const { dismiss, markShown } = useNextMessageSuggestionStore.getState();
    if (!enabled) dismiss(conversationKey, 'off');
    else if (text) markShown(conversationKey);
    // Also stops a prediction still on its way, which would otherwise land once
    // the user clears what they wrote.
    else if (!isEmpty) dismiss(conversationKey, 'typing');
  }, [conversationKey, enabled, isEmpty, suggestion, text]);

  /** Input-method composition writes on screen before the document changes. */
  const handleCompositionStart = useCallback(() => {
    if (conversationKey)
      useNextMessageSuggestionStore.getState().dismiss(conversationKey, 'typing');
  }, [conversationKey]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (!editor || !conversationKey) return false;

      const { accept, dismiss } = useNextMessageSuggestionStore.getState();

      // The editor reports its content with a delay, so one letter typed and
      // deleted again would bring the suggestion back.
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
        dismiss(conversationKey, 'typing');
        return false;
      }

      if (!text || shouldIgnoreInputHistoryKeyDown(event, isComposingRef.current)) return false;

      if (event.key === 'Escape') {
        dismiss(conversationKey, 'esc');
        return true;
      }

      if (event.key !== 'Tab') return false;

      const accepted = accept(conversationKey);
      if (!accepted) return false;

      editor.setDocument('markdown', accepted, { keepHistory: true });
      // setDocument can drop the focus and leaves the caret at the start; the user
      // goes on writing after the text, or sends it.
      requestAnimationFrame(() => {
        editor.focus();
        editor.getLexicalEditor()?.update(() => {
          $getRoot().selectEnd();
        });
      });
      return true;
    },
    [conversationKey, editor, isComposingRef, text],
  );

  return { handleCompositionStart, handleKeyDown, text };
};
