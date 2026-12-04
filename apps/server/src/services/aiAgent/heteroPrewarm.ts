import type { PrewarmHeteroAgentResult } from '@lobechat/heterogeneous-agents/protocol';
import type { HeteroPermissionMode, LobeAgentAgencyConfig } from '@lobechat/types';
import { and, eq, isNull } from 'drizzle-orm';

import { TopicModel } from '@/database/models/topic';
import { agents } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { deviceGateway } from '@/server/services/deviceGateway';

import { resolveDispatchPermissionMode } from './pipeline/heteroDispatch/permissionMode';

export interface PrewarmHeteroAgentInput {
  agentId: string;
  /** The device the composer would send to (its effective bound device). */
  deviceId: string;
  /** The mode the new-topic chip shows: the first run of a new topic starts in it. */
  permissionMode?: HeteroPermissionMode;
  topicId?: string;
}

const skipped = (reason: string): PrewarmHeteroAgentResult => ({ reason, status: 'skipped' });

/**
 * Someone is typing to a Claude Code agent: have the device its next run goes
 * to start a Claude Code that run can claim. Best-effort and side-effect free
 * for the conversation: a skip or failure only means the next run starts cold.
 *
 * Only the caller's own device is reached (the gateway call is scoped to the
 * caller), and never for an account-pool agent: the pool picks the device at
 * send time. The device decides the rest (credentials, a run in progress).
 * The caller owns authorization of the agent and topic.
 */
export const prewarmHeteroAgent = async (
  scope: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  input: PrewarmHeteroAgentInput,
): Promise<PrewarmHeteroAgentResult> => {
  const { db, userId, workspaceId } = scope;
  const [agent] = await db
    .select({ agencyConfig: agents.agencyConfig })
    .from(agents)
    .where(
      and(
        eq(agents.id, input.agentId),
        workspaceId
          ? eq(agents.workspaceId, workspaceId)
          : and(eq(agents.userId, userId), isNull(agents.workspaceId)),
      ),
    )
    .limit(1);
  const agencyConfig = agent?.agencyConfig as LobeAgentAgencyConfig | null | undefined;
  const heteroType = agencyConfig?.heterogeneousProvider?.type;
  if (heteroType !== 'claude-code') return skipped('not a Claude Code agent');
  if (agencyConfig?.accountPoolId) return skipped('account-pool agents pick a device per run');

  const topic = input.topicId
    ? await new TopicModel(db, userId, workspaceId).findById(input.topicId)
    : undefined;

  const result = await deviceGateway.prewarmHeteroAgent(
    { deviceId: input.deviceId, userId },
    {
      agentId: input.agentId,
      agentType: heteroType,
      permissionMode: resolveDispatchPermissionMode({
        heteroType,
        // A topic not created yet is born with the chip's mode (`resolveInitialTopicMetadata`).
        topicMetadata: input.topicId
          ? topic?.metadata
          : { heteroPermissionMode: input.permissionMode },
      }),
      // Same read as `HeterogeneousAgentService.getHeterogeneousResumeSessionId`.
      resumeSessionId: topic?.metadata?.heteroSessionId,
      topicId: input.topicId,
    },
  );
  return result ?? skipped('device unreachable');
};
