import type { UIChatMessage } from '@lobechat/types';
import useSWR from 'swr';

import { messageService } from '@/services/message';
import {
  mergeStoredReasonings,
  mergeStoredToolPayloads,
  selectOmittedReasoningIds,
  selectProjectedToolIds,
} from '@/services/message/hydrateProjectedTools';

// A PDF serializes tool results, but never the projected reasoning or replay fields.
export const useExportToolMessages = (messages: UIChatMessage[]) => {
  const ids = selectProjectedToolIds(messages);
  const { data, isValidating, mutate } = useSWR(
    ids.length > 0 ? ['shareExportToolPayloads', ...ids] : null,
    ([, ...ids]: string[]) => messageService.getToolResultPayloads(ids),
    { revalidateOnFocus: false },
  );
  const restored = mergeStoredToolPayloads(messages, data);
  const missing = restored.missing.length > 0;

  return {
    // A partial response is already cached when a retry starts, so isLoading stays false.
    isHydrating: missing && isValidating,
    isIncomplete: missing && !isValidating,
    messages: restored.messages,
    retry: mutate,
  };
};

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
 * Only the fetched payload MAPs are cached. They are keyed by row id, so they
 * stay valid while the conversation grows; merging happens against the current
 * messages, so a new turn arriving with the modal open is exported too.
 */
export const useExportMessages = (messages: UIChatMessage[]) => {
  const tools = useExportToolMessages(messages);
  const omittedReasoningIds = selectOmittedReasoningIds(messages);

  const { data: reasoningData, isLoading: isLoadingReasonings } = useSWR(
    omittedReasoningIds.length > 0 ? ['shareExportReasonings', ...omittedReasoningIds] : null,
    ([, ...ids]: string[]) => messageService.getReasonings(ids),
    { revalidateOnFocus: false },
  );

  const hydratedAll = mergeStoredReasonings(tools.messages, reasoningData);

  // A row we could not restore would serialize as an empty result and import
  // would take it as the truth, so the export stays blocked rather than
  // quietly shipping a lossy file.
  return {
    isHydrating: tools.isHydrating || (omittedReasoningIds.length > 0 && isLoadingReasonings),
    isIncomplete: tools.isIncomplete || (!isLoadingReasonings && hydratedAll.missing.length > 0),
    messages: hydratedAll.messages,
  };
};
