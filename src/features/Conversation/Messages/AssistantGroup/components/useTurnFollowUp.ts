import { useChatStore } from '@/store/chat';
import { operationSelectors } from '@/store/chat/selectors';

import { useQueueView } from '../../../hooks/useQueueView';
import { contextSelectors, dataSelectors, useConversationStore } from '../../../store';

/** Whether a follow-up, read or still on its way, is shown right below this turn. */
export const useHasFollowUpBelow = (rowId: string, isLatestItem?: boolean): boolean => {
  const hasSteerBelow = useConversationStore(dataSelectors.hasOnlySteersBelow(rowId));
  const hasPending = useQueueView().pending.length > 0;
  return hasSteerBelow || (!!isLatestItem && hasPending);
};

/**
 * Whether this turn is being stopped to answer a follow-up. It stays as it is
 * until the next turn starts, instead of folding and unfolding in between.
 */
export const useIsTurnHandingOff = (rowId: string, isLatestItem?: boolean): boolean => {
  const context = useConversationStore(contextSelectors.context);
  const isHandingOff = useChatStore(operationSelectors.isSteerHandoffPending(context));
  const hasSteerBelow = useConversationStore(dataSelectors.hasOnlySteersBelow(rowId));
  return isHandingOff && (!!isLatestItem || hasSteerBelow);
};
