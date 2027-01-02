import type { UIChatMessage } from '@lobechat/types';
import { useQuery } from '@tanstack/react-query';
import { nanoid } from 'nanoid';
import { useState } from 'react';
import useSWR from 'swr';

import { messageService } from '@/services/message';
import {
  mergeStoredReasonings,
  mergeStoredToolPayloads,
  selectOmittedReasoningIds,
  selectProjectedToolIds,
} from '@/services/message/hydrateProjectedTools';

/**
 * The messages an export may serialize.
 *
 * The store holds render-facing view models, whose tool payloads and historical
 * reasoning text live on the server until a card asks for them. An export has
 * no card to expand: it serializes what it is handed, calls the result lossless,
 * and import later treats it as authoritative — so a projected row would
 * silently turn a tool result or reasoning block into an empty string,
 * permanently, on the round trip.
 *
 * Restoring them when this tab opens is the right moment: the user asked for
 * the export, and the preview renders from the same value.
 *
 * Only the fetched payload MAPs are kept. Merging happens against the current
 * messages, so a new turn arriving with the modal open is exported too.
 */
export const useExportMessages = (messages: UIChatMessage[]) => {
  const omittedToolIds = selectProjectedToolIds(messages);
  const omittedReasoningIds = selectOmittedReasoningIds(messages);

  // An edit keeps the row id, so the time and stored length tell whether the text may have changed.
  // Server rows carry dates, local edits carry numbers.
  const revisions = messages
    .filter((message) => message.payloadOmitted)
    .map(({ contentLength, updatedAt }) => [+new Date(updatedAt), contentLength]);
  const needed = JSON.stringify([omittedToolIds, revisions]);

  // Each time other tool text is needed, and on each `reloadTools`, a new read starts under its own
  // id. The text or failure of an older read, finished or not, can then never count for this one.
  const startRead = () => ({ id: nanoid(), needed });
  const [read, setRead] = useState(startRead);
  if (read.needed !== needed) setRead(startRead);

  const {
    data: toolData,
    failureCount,
    isFetching: isReadingTools,
  } = useQuery({
    enabled: omittedToolIds.length > 0,
    gcTime: 0,
    networkMode: 'always',
    queryFn: () => messageService.getToolResultPayloads(omittedToolIds),
    queryKey: ['shareExportToolPayloads', read.id],
    refetchOnReconnect: 'always',
    retry: true,
    staleTime: Infinity,
  });

  const { data: reasoningData, isLoading: isLoadingReasonings } = useSWR(
    omittedReasoningIds.length > 0 ? ['shareExportReasonings', ...omittedReasoningIds] : null,
    ([, ...ids]: string[]) => messageService.getReasonings(ids),
    { revalidateOnFocus: false },
  );

  const hydratedTools = mergeStoredToolPayloads(messages, toolData);
  const hydratedAll = mergeStoredReasonings(hydratedTools.messages, reasoningData);

  const isHydrating = isReadingTools || (omittedReasoningIds.length > 0 && isLoadingReasonings);

  // A row we could not restore would serialize as an empty result and import
  // would take it as the truth, so the export stays blocked rather than
  // quietly shipping a lossy file.
  return {
    isHydrating,
    isIncomplete:
      // A failed read repeats by itself under the same id. Until it succeeds, the text is missing or,
      // if it was read before, may be old.
      failureCount > 0 ||
      (!isReadingTools && hydratedTools.missing.length > 0) ||
      (!isLoadingReasonings && hydratedAll.missing.length > 0),
    messages: hydratedAll.messages,
    /** Reads the tool text again. */
    reloadTools: () => setRead(startRead),
  };
};
