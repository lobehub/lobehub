import { useRef } from 'react';

import type { LoopClient, LoopPreviewQuery } from '@/services/agentLoop';

import { confirmedBudget, type LoopBudgetDetails, readLoopContext } from './loopContext';
import { useLoopControl } from './useLoopControl';

export interface LoopBudgetRequest {
  active: boolean;
  client: Pick<LoopClient, 'preview' | 'context'>;
  evidence: string;
  operationId?: string;
  query: LoopPreviewQuery;
}

/** Confirmed usage survives a preparing frame, but never a change of branch,
 * model or operation. Account, workspace and client are scoped by LoopControlScope. */
export const loopBudgetIdentity = ({ query, operationId }: LoopBudgetRequest) =>
  JSON.stringify([
    query.agentId,
    query.topicId,
    query.threadId,
    query.parentMessageId,
    operationId,
    query.provider,
    query.model,
  ]);

export function useLoopBudget({ active, client, evidence, operationId, query }: LoopBudgetRequest) {
  const confirmed = useRef<LoopBudgetDetails | undefined>(undefined);
  return useLoopControl<LoopBudgetDetails>(
    evidence,
    async (signal) => {
      const value = await readLoopContext(client, query, operationId, signal, active);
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
