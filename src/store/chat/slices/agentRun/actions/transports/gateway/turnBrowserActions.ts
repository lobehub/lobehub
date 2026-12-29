import type { ToolResultMessage } from '@lobechat/agent-gateway-client';
import type { TurnOpenCall } from '@lobechat/types';
import { delay } from 'es-toolkit';
import { nanoid } from 'nanoid';

import { type TurnClient, TurnRequestError } from '@/services/goAgentRuntime';
import type { ChatStore } from '@/store/chat/store';

import type { TurnSubscription } from './turnSubscription';

type Result = Omit<ToolResultMessage, 'type' | 'workRegistration'>;

/** Both requests may be repeated: this window gets the same answer again. */
const insist = async <T>(deadline: number, send: () => Promise<T>): Promise<T> => {
  for (let wait = 500; ; wait *= 2) {
    try {
      return await send();
    } catch (error) {
      const refused = error instanceof TurnRequestError && error.status < 500;
      if (refused || Date.now() + wait >= deadline) throw error;
      await delay(wait);
    }
  }
};

const run = async (
  { claim, receipt }: Pick<TurnClient, 'claim' | 'receipt'>,
  { deadline = 0, dispatchId }: TurnOpenCall,
  turnId: string,
  execute: ChatStore['internal_executeClientTool'],
  localOperationId?: string,
) => {
  const clientId = nanoid();
  // What runs is what the server hands out, never what the event names.
  const taken = await insist(deadline, () => claim({ clientId, dispatchId, turnId }));
  if (!taken) return;
  const { call, grant } = taken;
  const startedAt = Date.now();
  let outcome: Result | undefined;
  await execute(
    { ...call, executionTimeoutMs: deadline - startedAt },
    {
      localOperationId,
      onResult: ({ workRegistration: _, ...result }) => {
        outcome = result;
      },
      operationId: turnId,
    },
  );
  if (!outcome) return;
  const result = { ...outcome, executionTimeMs: Date.now() - startedAt };
  await insist(deadline, () => receipt({ dispatchId, grant, result, turnId }));
};

/** Runs the calls of a turn that need this window, each one once. */
export const bindBrowserActions = (
  turn: TurnSubscription,
  execute: ChatStore['internal_executeClientTool'],
  localOperationId?: string,
) => {
  const seen = new Set<string>();
  turn.onToolCall = (call) => {
    if (seen.has(call.dispatchId)) return;
    seen.add(call.dispatchId);
    run(turn.client, call, turn.operationId, execute, localOperationId).catch((error) => {
      console.error('[Gateway] A tool call of the turn did not complete here:', error);
    });
  };
};
