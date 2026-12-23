import { useCallback } from 'react';

import { useChatStore } from '@/store/chat';

/**
 * Arguments edited on an approval card. Only the approval sends them.
 *
 * They live in the chat store because an approval hides the card at once: when
 * it fails or is stopped, the card comes back as a new instance (in the global
 * approval island, with a new conversation store) and must still show, and
 * send, what the user wrote.
 */
export const useStagedArguments = (toolMessageId: string) => {
  const stagedArguments = useChatStore(
    (s): Record<string, unknown> | undefined => s.stagedToolArguments[toolMessageId],
  );
  const stageToolArguments = useChatStore((s) => s.stageToolArguments);

  // Read at approval time, after the editor flushed its last change.
  const getStagedArguments = useCallback(
    (): Record<string, unknown> | undefined =>
      useChatStore.getState().stagedToolArguments[toolMessageId],
    [toolMessageId],
  );
  const stageArguments = useCallback(
    (args: Record<string, unknown> | undefined) => stageToolArguments(toolMessageId, args),
    [stageToolArguments, toolMessageId],
  );
  return { getStagedArguments, stageArguments, stagedArguments };
};
