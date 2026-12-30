import type { UIChatMessage } from '@lobechat/types';
import { useMemo, useRef } from 'react';

import {
  agentSignalActions,
  type AgentSignalReceiptsParams,
  type AgentSignalReceiptView,
  agentSignalSelectors,
  useAgentSignalStore,
} from '@/store/agentSignal';

import { collectSteerChains } from '../../store/slices/data/steerChains';

export type { AgentSignalReceiptView } from '@/store/agentSignal';

const EMPTY_RECEIPTS: AgentSignalReceiptView[] = [];

export const useAgentSignalReceipts = (input: {
  agentId?: string | null;
  displayMessages: UIChatMessage[];
  enabled?: boolean;
  /**
   * Hold back receipts anchored to the in-flight turn (the last user message and
   * everything after it) until the agent run finishes, so a card never lands
   * between tool calls of a run that is still going.
   */
  holdLatestTurn?: boolean;
  pollingSignal?: string | null;
  topicId?: string | null;
}) => {
  // TODO: Migrate Agent Signal receipt visibility to a dedicated product capability flag.
  const shouldFetch = input.enabled === true && Boolean(input.agentId && input.topicId);
  const params = useMemo<AgentSignalReceiptsParams | null>(
    () => (shouldFetch ? { agentId: input.agentId!, topicId: input.topicId! } : null),
    [shouldFetch, input.agentId, input.topicId],
  );
  const scopeKey = params ? `${params.agentId}:${params.topicId}` : undefined;
  const pollingKey = scopeKey ? `${scopeKey}:${input.pollingSignal ?? ''}` : undefined;
  const scopeKeyRef = useRef<string | undefined>(undefined);
  const pollingKeyRef = useRef<string | undefined>(undefined);

  // Opening a topic (again) reconciles its whole head; polls stay incremental.
  if (scopeKeyRef.current !== scopeKey) {
    scopeKeyRef.current = scopeKey;
    if (params) agentSignalActions.requestFullReceiptHead(params);
  }

  // New work in the topic (or opening it) restarts the polling window.
  if (pollingKeyRef.current !== pollingKey) {
    pollingKeyRef.current = pollingKey;
    if (params) agentSignalActions.startReceiptPolling(params);
  }

  agentSignalActions.useFetchReceipts(params);

  const receipts = useAgentSignalStore(agentSignalSelectors.getReceipts(params)) ?? EMPTY_RECEIPTS;

  const receiptsByAnchor = useMemo(
    () =>
      groupAgentSignalReceiptsByEffectiveAnchor({
        displayMessages: input.displayMessages,
        holdLatestTurn: input.holdLatestTurn,
        receipts,
      }),
    [input.displayMessages, input.holdLatestTurn, receipts],
  );

  return { receiptsByAnchor };
};

interface GroupAgentSignalReceiptsByEffectiveAnchorInput {
  displayMessages: UIChatMessage[];
  holdLatestTurn?: boolean;
  receipts: AgentSignalReceiptView[];
}

const resolveAssistantReplyFromTrigger = (
  triggerMessageId: string | undefined,
  displayMessages: UIChatMessage[],
) => {
  if (!triggerMessageId) return undefined;

  return displayMessages.find(
    (message) =>
      (message.role === 'assistant' || message.role === 'assistantGroup') &&
      message.parentId === triggerMessageId,
  )?.id;
};

const resolveDisplayedAnchorMessageId = (
  anchorMessageId: string,
  displayMessages: UIChatMessage[],
) => {
  const { hostOf } = collectSteerChains(displayMessages);

  if (displayMessages.some((message) => message.id === anchorMessageId)) {
    return hostOf.get(anchorMessageId) ?? anchorMessageId;
  }

  const assistantGroupId = displayMessages.find(
    (message) =>
      message.role === 'assistantGroup' &&
      message.children?.some((block) => block.id === anchorMessageId),
  )?.id;

  return assistantGroupId ? (hostOf.get(assistantGroupId) ?? assistantGroupId) : undefined;
};

const resolveEffectiveAnchorMessageId = (
  receipt: AgentSignalReceiptView,
  displayMessages: UIChatMessage[],
) => {
  if (receipt.anchorMessageId) {
    return resolveDisplayedAnchorMessageId(receipt.anchorMessageId, displayMessages);
  }
  if (!receipt.triggerMessageId) return undefined;

  const assistantReplyId = resolveAssistantReplyFromTrigger(
    receipt.triggerMessageId,
    displayMessages,
  );
  if (assistantReplyId) return resolveDisplayedAnchorMessageId(assistantReplyId, displayMessages);

  // Display fallback belongs here, not in the persisted receipt. A trigger-only
  // receipt tells us why the signal fired; the UI can attach it to the assistant
  // reply when that row exists, or keep it visible on the triggering user message
  // while the assistant row is still unavailable.
  return receipt.triggerMessageId;
};

/**
 * Ids of the last non-steer user message and every row after it: the turn a running agent is
 * still writing. Steer messages sent mid-run belong to that same turn, so the walk passes them.
 */
const collectLatestTurnMessageIds = (displayMessages: UIChatMessage[]) => {
  const ids = new Set<string>();

  for (let index = displayMessages.length - 1; index >= 0; index--) {
    const message = displayMessages[index];
    ids.add(message.id);
    if (message.role === 'user' && !message.metadata?.steer) break;
  }

  return ids;
};

const groupAgentSignalReceiptsByEffectiveAnchor = ({
  displayMessages,
  holdLatestTurn,
  receipts,
}: GroupAgentSignalReceiptsByEffectiveAnchorInput) => {
  const receiptsByAnchor = new Map<string, AgentSignalReceiptView[]>();
  const heldAnchorIds = holdLatestTurn ? collectLatestTurnMessageIds(displayMessages) : undefined;

  for (const receipt of receipts) {
    const anchorMessageId = resolveEffectiveAnchorMessageId(receipt, displayMessages);
    if (!anchorMessageId) continue;
    if (heldAnchorIds?.has(anchorMessageId)) continue;

    receiptsByAnchor.set(anchorMessageId, [
      ...(receiptsByAnchor.get(anchorMessageId) ?? []),
      receipt,
    ]);
  }

  return receiptsByAnchor;
};
