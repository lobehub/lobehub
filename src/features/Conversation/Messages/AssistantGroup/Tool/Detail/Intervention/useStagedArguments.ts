import { useCallback } from 'react';

import {
  getStagedToolArguments,
  stageToolArguments,
  useStagedToolArguments,
} from '@/store/chat/slices/agentRun/stagedToolArguments';

/**
 * Arguments edited on one approval card. Only the approval sends them.
 *
 * They are kept outside the card because an approval hides it at once: when it
 * fails or is stopped, the card comes back as a new instance (in the global
 * approval island, with a new conversation store) and must still show, and
 * send, what the user wrote.
 */
export const useStagedArguments = (toolMessageId: string) => {
  const stagedArguments = useStagedToolArguments()[toolMessageId];
  const getStagedArguments = useCallback(
    () => getStagedToolArguments()[toolMessageId],
    [toolMessageId],
  );
  const stageArguments = useCallback(
    (args: Record<string, unknown> | undefined) => stageToolArguments(toolMessageId, args),
    [toolMessageId],
  );
  return { getStagedArguments, stageArguments, stagedArguments };
};
