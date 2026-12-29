import { useRef } from 'react';

import type { TurnClient, TurnPreviewQuery } from '@/services/goAgentRuntime';

import { confirmedBudget, readTurnContext, type TurnBudgetDetails } from './turnContext';
import { useTurnControl } from './useTurnControl';

export interface TurnBudgetRequest {
  active: boolean;
  client: Pick<TurnClient, 'preview' | 'context'>;
  evidence: string;
  operationId?: string;
  query: TurnPreviewQuery;
}

/** Confirmed usage survives a preparing frame, but never a change of branch,
 * model or operation. Account, workspace and client are scoped by TurnControlScope. */
export const turnBudgetIdentity = ({ query, operationId }: TurnBudgetRequest) =>
  JSON.stringify([
    query.agentId,
    query.topicId,
    query.threadId,
    operationId,
    query.provider,
    query.model,
  ]);

export function useTurnBudget({ active, client, evidence, operationId, query }: TurnBudgetRequest) {
  const confirmed = useRef<TurnBudgetDetails | undefined>(undefined);
  return useTurnControl<TurnBudgetDetails>(
    evidence,
    async (signal) => {
      const value = await readTurnContext(client, query, operationId, signal, active);
      return confirmedBudget(
        {
          ...value,
          preview: { ...value.preview, sampledAt: value.preview.sampledAt ?? Date.now() },
        },
        confirmed.current,
      );
    },
    {
      onError: () => {
        confirmed.current = undefined;
      },
      onSuccess: (value) => {
        confirmed.current = value;
      },
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
    },
  );
}
