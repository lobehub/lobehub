import type { ClaudeCodeAccountRouting } from '@lobechat/heterogeneous-agents/quota';
import type { AgentRunCredential } from '@lobechat/types';

import { TopicModel } from '@/database/models/topic';

import {
  buildRunAccountRecord,
  recordRunAccount,
} from '../../aiAgent/pipeline/heteroDispatch/runAccountRecord';
import {
  describePlanAccount,
  resolveClaudeAccountPlan,
  resolveSuppliedAccount,
} from '../../aiAgent/pipeline/heteroDispatch/runLogin';
import type { LockedTurn } from '../state';

export type ExternalLogin = {
  claudeAccountRouting?: ClaudeCodeAccountRouting;
  runCredential?: AgentRunCredential;
};

/**
 * The login the user picked for this run, resolved the way the previous engine
 * does right before it dispatches. It goes out with the reply to the device
 * that claimed the run and must never be stored: not in the plan, the turn
 * state or a receipt. Every claim resolves it again.
 */
export async function resolveExternalLogin({
  db,
  row,
  state,
}: LockedTurn): Promise<ExternalLogin | undefined> {
  const { agentType, deviceId } = state.external!;
  const { agentId, id: operationId, topicId, userId } = row;
  if (!agentId || !topicId) return;
  const workspaceId = row.workspaceId ?? undefined;
  const scope = { userId, ...(workspaceId && { workspaceId }) };
  const [devicePlan, supplied] = await Promise.all([
    // Admission refuses agents that bring their own environment.
    resolveClaudeAccountPlan(
      { db, userId, workspaceId },
      { agentId, deviceId, heteroType: agentType },
    ),
    resolveSuppliedAccount(new TopicModel(db, userId, workspaceId), {
      ...scope,
      agentId,
      agentType,
      deviceId,
      operationId,
      topicId,
    }),
  ]);
  const { credential, purchaseId } = supplied;
  await recordRunAccount(
    { db, userId, workspaceId },
    operationId,
    buildRunAccountRecord({
      deviceId,
      devicePlan,
      plan: await describePlanAccount(scope, purchaseId, Boolean(credential)),
      scheduledAt: new Date(),
    }),
  );
  if (!credential && !devicePlan?.routing) return;
  return {
    ...(devicePlan?.routing && { claudeAccountRouting: devicePlan.routing }),
    ...(credential && { runCredential: credential }),
  };
}
