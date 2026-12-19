import type { ChatTopicMetadata } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { readLoopDeployment } from '@/server/modules/AgentLoop/configuration';

function requiresGateway(): never {
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'This conversation requires the Go agent gateway.',
  });
}

export function assertLegacyTopic(metadata?: ChatTopicMetadata | null) {
  if (metadata?.harness === 'go-v1') requiresGateway();
}

export function assertLegacyNewTopic(
  userId: string,
  agentId?: string | null,
  workspaceId?: string | null,
) {
  if (!agentId || workspaceId) return;
  const deployment = readLoopDeployment();
  if (
    deployment?.LOOP_ENABLED_USERS.includes(userId) &&
    deployment.LOOP_ENABLED_AGENTS.includes(agentId)
  )
    requiresGateway();
}

/** Old clients can also append directly through createMessage or a batch. */
export async function assertLegacyMessageTargets(
  ctx: { db: LobeChatDatabase; userId: string; workspaceId?: string | null },
  topicIds: string[],
) {
  if (!topicIds.length) return;
  const topics = await new TopicModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined).findByIds([
    ...new Set(topicIds),
  ]);
  for (const topic of topics) assertLegacyTopic(topic.metadata);
}
