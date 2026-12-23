import { useCallback } from 'react';

import { useConversationStore, useConversationStoreApi } from '../../../../../store';

/**
 * Arguments edited on an approval card that only the approval itself sends.
 *
 * They live in the conversation store because an approval hides the card at
 * once: when it fails, the card comes back as a new instance and must still
 * show, and send, what the user wrote.
 */
export const useStagedArguments = (toolMessageId: string) => {
  const storeApi = useConversationStoreApi();
  const stagedArguments = useConversationStore(
    (s): Record<string, unknown> | undefined => s.stagedToolArguments[toolMessageId],
  );
  const stageToolArguments = useConversationStore((s) => s.stageToolArguments);

  // Read at approval time, after the editor flushed its last change.
  const getStagedArguments = useCallback(
    (): Record<string, unknown> | undefined =>
      storeApi.getState().stagedToolArguments[toolMessageId],
    [storeApi, toolMessageId],
  );
  const stageArguments = useCallback(
    (args: Record<string, unknown> | undefined) => stageToolArguments(toolMessageId, args),
    [stageToolArguments, toolMessageId],
  );
  return { getStagedArguments, stageArguments, stagedArguments };
};
