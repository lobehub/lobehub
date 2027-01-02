import type { IEditor } from '@lobehub/editor';
import { $getRoot, $isParagraphNode } from 'lexical';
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
  /** The reported state, half a second late: good for feedback, not for what is on screen. */
  isEmpty: boolean;
}

/**
 * Nothing in the input at all, the state the editor shows its placeholder in. Read from the editor
 * itself: the reported state is late, and calls spaces or an empty list item empty too.
 */
const isBlank = (editor: IEditor) =>
  !!editor
    .getLexicalEditor()
    ?.getEditorState()
    .read(() => {
      const root = $getRoot();
      const first = root.getFirstChild();
      return !first || (root.getChildrenSize() === 1 && $isParagraphNode(first) && first.isEmpty());
    });

/**
 * The predicted next message as grey text in the empty input. Tab fills it in
 * for the user to check and send, and Escape closes it. Writing something else
 * only covers it: the editor hides its placeholder, and shows it again as soon as
 * the input is empty.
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
  const text = enabled && isCurrent ? suggestion?.text : undefined;

  useEffect(() => {
    if (!conversationKey) return;
    const { dismiss, markShown, markTyped } = useNextMessageSuggestionStore.getState();
    if (!enabled) dismiss(conversationKey, 'off');
    else if (!isEmpty) markTyped(conversationKey);
    else if (text) markShown(conversationKey);
  }, [conversationKey, enabled, isEmpty, suggestion, text]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key !== 'Tab' && event.key !== 'Escape') return false;
      if (!editor || !conversationKey || !text || !isBlank(editor)) return false;
      if (shouldIgnoreInputHistoryKeyDown(event, isComposingRef.current)) return false;

      const { accept, dismiss } = useNextMessageSuggestionStore.getState();

      if (event.key === 'Escape') {
        dismiss(conversationKey, 'esc');
        return true;
      }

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

  return { handleKeyDown, text };
};
