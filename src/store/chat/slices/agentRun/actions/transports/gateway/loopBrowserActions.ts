import type { ToolResultMessage } from '@lobechat/agent-gateway-client';
import type { LoopOpenCall } from '@lobechat/types';
import { delay } from 'es-toolkit';
import { nanoid } from 'nanoid';

import { type LoopClient, LoopRequestError } from '@/services/agentLoop';
import type { ChatStore } from '@/store/chat/store';

import type { LoopSubscription } from './loopSubscription';

type Result = Omit<ToolResultMessage, 'type' | 'workRegistration'>;

/** Both requests may be repeated: this window gets the same answer again. */
const insist = async <T>(deadline: number, send: () => Promise<T>): Promise<T> => {
  for (let wait = 500; ; wait *= 2) {
    try {
      return await send();
    } catch (error) {
      const refused = error instanceof LoopRequestError && error.status < 500;
      if (refused || Date.now() + wait >= deadline) throw error;
      await delay(wait);
    }
  }
};

const run = async (
  { claim, receipt }: Pick<LoopClient, 'claim' | 'receipt'>,
  { deadline = 0, dispatchId }: LoopOpenCall,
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
  loop: LoopSubscription,
  execute: ChatStore['internal_executeClientTool'],
  localOperationId?: string,
) => {
  const seen = new Set<string>();
  loop.onToolCall = (call) => {
    if (seen.has(call.dispatchId)) return;
    seen.add(call.dispatchId);
    run(loop.client, call, loop.operationId, execute, localOperationId).catch((error) => {
      console.error('[Gateway] A tool call of the turn did not complete here:', error);
    });
  };
};
