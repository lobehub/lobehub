import type { ChatTopicMetadata } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import type { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';

function requiresGateway(): never {
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'This conversation requires the Go agent gateway.',
  });
}

export function assertLegacyTopic(metadata?: ChatTopicMetadata | null) {
  if (metadata?.harness === 'go-v1') requiresGateway();
}

export async function assertLegacyNewTopic(
  agentModel: Pick<AgentModel, 'getAgentToolPolicy'>,
  agentId?: string | null,
) {
  if (
    agentId &&
    (await agentModel.getAgentToolPolicy(agentId))?.chatConfig?.newTopicHarness === 'go-v1'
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
