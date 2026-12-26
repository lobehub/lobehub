import type { AgentState } from '@lobechat/agent-runtime';
import { toAgentShareVisitorIds } from '@lobechat/types';
import debug from 'debug';

import { assertVisitorBilling } from '@/business/server/agent-share/visitorBilling';

import { type AgentExecutionResult } from '../types';
import type { AgentRuntimeDelegate, AgentRuntimeServiceContext } from './types';

const log = debug('lobe-server:agent-runtime-service');

/** What this module reads off the service. */
export type ShareRunGateDeps = Pick<
  AgentRuntimeServiceContext,
  'completionLifecycle' | 'coordinator' | 'interruptOperation'
>;

/**
 * Whether an Agent Share visitor run has lost its authorization. Fails closed:
 * a read failure is treated as revoked. Non-share runs are never revoked.
 */
export async function isShareRunRevoked(
  verify: AgentRuntimeDelegate['verifyShareRunStillAuthorized'],
  operationId: string,
  stepIndex: number,
  agentState: AgentState,
): Promise<boolean> {
  const shareMarker = agentState.principal?.actor?.shareVisitor;
  if (!shareMarker?.agentId || !shareMarker.shareId) return false;
  try {
    if (shareMarker.visitorScope) {
      const { provider, workspaceId } = shareMarker.visitorScope;
      await assertVisitorBilling({ ...toAgentShareVisitorIds(shareMarker), workspaceId }, provider);
    }
    if (!verify) return false;
    return !(await verify({
      agentId: shareMarker.agentId,
      shareId: shareMarker.shareId,
      visitorUserId: shareMarker.visitorUserId,
    }));
  } catch (error) {
    log('[%s][%d] Share run authorization re-check failed: %O', operationId, stepIndex, error);
    return true;
  }
}

/** Why a run is being ended from outside before its next step. */
export type RunRevocationReason = 'owner-banned' | 'share-revoked';

/**
 * Terminate a run whose authorization was revoked mid-flight (see the
 * per-step checks in `executeStep`): an Agent Share visitor run whose share
 * was revoked, or any run whose owner was banned.
 *
 * Persists `interrupted` onto the already-loaded state — the same terminal
 * status a visitor's own Stop produces — so the client's stream settles
 * normally instead of hanging. Falls back to `interruptOperation` when no
 * state was readable. A persistence failure is logged, never rethrown: the
 * run must stop regardless of whether the terminal status could be written.
 *
 * The completion lifecycle (`emitSignalEvents` + `dispatchHooks`) must run
 * here too: this abort short-circuits `executeStep` before `runtime.step()`,
 * so no downstream path is left to persist the terminal status. Without it
 * `saveAgentState` would only update the runtime-state cache and publish the
 * terminal stream event, leaving `agent_operations` stuck on `running` —
 * which `TopicModel.tryReserveTaskCallback` then reads as a live run and
 * blocks the visitor's next send on that topic for the abandoned-run TTL.
 */
export async function buildShareAbortResult(
  deps: ShareRunGateDeps,
  operationId: string,
  state: AgentState | null | undefined,
  reason: RunRevocationReason = 'share-revoked',
): Promise<AgentExecutionResult> {
  log('[%s] Aborting run — no longer authorized (%s)', operationId, reason);

  try {
    if (state) {
      const interruptedState: AgentState = {
        ...state,
        lastModified: new Date().toISOString(),
        status: 'interrupted',
      };
      await deps.coordinator.saveAgentState(operationId, interruptedState);

      await deps.completionLifecycle.emitSignalEvents(operationId, interruptedState, 'interrupted');
      await deps.completionLifecycle.dispatchHooks(operationId, interruptedState, 'interrupted');
    } else {
      await deps.interruptOperation(operationId);
    }
  } catch (error) {
    log('[%s] Failed to persist interrupted state for an aborted run: %O', operationId, error);
  }

  return {
    nextStepScheduled: false,
    state: { status: 'interrupted' },
    stepResult: null,
    success: false,
  };
}
