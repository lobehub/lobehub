import type { ToolResultMessage } from '@lobechat/agent-gateway-client';
import type { LoopAction, LoopReceiptInput } from '@lobechat/types';
import { nanoid } from 'nanoid';

import type { ChatStore } from '@/store/chat/store';

import type { LoopSubscription } from './loopSubscription';

type Executor = ChatStore['internal_executeClientTool'];
type Result = Omit<ToolResultMessage, 'type'>;

/**
 * Claim before dispatch, then retry only the receipt. The signed-in API supplies
 * the canonical tool identity. Never derive executable names from WS events.
 */
export const bindBrowserActions = (
  loop: LoopSubscription,
  execute: Executor,
  localOperationId?: string,
  autoExecute = true,
) => {
  const seen = new Set<string>();
  const claims = new Map<string, string>();
  const delivering = new Set<string>();
  const pending = new Map<string, LoopReceiptInput>();
  const deliver = async (actionId: string) => {
    const receipt = pending.get(actionId);
    if (!receipt || delivering.has(actionId)) return;
    delivering.add(actionId);
    try {
      await loop.client.receipt(actionId, receipt);
      pending.delete(actionId);
    } finally {
      delivering.delete(actionId);
      loop.refresh();
    }
  };
  const dispatch = async (action: LoopAction, manual = false) => {
    if (
      action.deadlineMs <= Date.now() ||
      action.executor !== 'browser' ||
      action.status !== 'approved'
    )
      return;
    const key = action.actionId;
    if (seen.has(key)) return;
    if (!manual && claims.has(key)) return;
    seen.add(key);
    const claimId = claims.get(key) ?? nanoid();
    claims.set(key, claimId);
    const claim = await loop.client
      .claim(action.actionId, {
        argsDigest: action.argsDigest,
        claimId,
        target: action.target,
        version: action.version,
      })
      .catch((error) => {
        // The server might already have granted a claim. Re-read the authoritative
        // state before offering a manual retry with the same claim ID.
        seen.delete(key);
        loop.refresh();
        throw error;
      });
    if (claim.alreadyDispatched || !claim.grant || claim.expiresAtMs <= Date.now()) return;
    const tool = claim.browserTool;
    const startedAtMs = Date.now();
    let result: Result | undefined;
    const authorized =
      tool &&
      tool.topicId === loop.topicId &&
      tool.identifier === action.target &&
      tool.callId === action.callId &&
      tool.arguments === action.arguments &&
      loop.getSnapshot()?.scope === 'owner';
    if (authorized) {
      const { callId, ...params } = tool;
      try {
        await execute(
          { ...params, toolCallId: callId, executionTimeoutMs: claim.expiresAtMs - startedAtMs },
          {
            localOperationId,
            operationId: loop.operationId,
            onResult: (outcome) => {
              result = outcome;
            },
          },
        );
      } catch {
        // An executor can throw after applying side effects. Keep the dispatch
        // identity consumed and report an uncertain outcome instead of retrying.
      }
    }
    const outcome = result as Result | undefined;
    let status: LoopReceiptInput['status'] = !authorized
      ? 'cancelled'
      : outcome?.success
        ? 'completed'
        : outcome
          ? 'failed'
          : 'unknown';
    let resultJson = 'null';
    if (outcome) {
      try {
        resultJson = JSON.stringify(outcome);
      } catch {
        status = 'unknown';
      }
    }
    const receipt: LoopReceiptInput = {
      dispatchId: claim.dispatchId,
      grant: claim.grant,
      receiptId: nanoid(),
      resultJson,
      startedAtMs,
      finishedAtMs: Date.now(),
      status,
    };
    pending.set(key, receipt);
    await deliver(key);
  };
  loop.browserAction = (id) => {
    if (delivering.has(id)) return;
    if (pending.has(id)) return 'retryReceipt';
    if (
      !seen.has(id) &&
      loop
        .getSnapshot()
        ?.pendingActions.some(
          (a) => a.actionId === id && a.status === 'approved' && a.deadlineMs > Date.now(),
        )
    )
      return 'execute';
  };
  loop.executeHere = async (actionId) => {
    const view = loop.getSnapshot();
    const action = view?.pendingActions.find((item) => item.actionId === actionId);
    if (!action || view?.scope !== 'owner') return;
    if (pending.has(actionId)) return deliver(actionId);
    await dispatch(action, true);
  };
  const observe = () => {
    const view = loop.getSnapshot();
    if (view?.scope !== 'owner') return;
    for (const action of view.pendingActions) {
      if (autoExecute && action.status === 'approved' && action.executor === 'browser')
        void dispatch(action).catch(() => {});
    }
  };
  loop.subscribe(observe);
  observe();
};
