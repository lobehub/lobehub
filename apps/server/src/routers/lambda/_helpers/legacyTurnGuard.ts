import type { ChatTopicMetadata, SendMessageGatewayHandoff } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import type { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';

type PendingSend = Partial<
  Pick<SendMessageGatewayHandoff, 'agentId' | 'topicId' | 'userMessageId'>
>;

function requiresGateway(pending?: PendingSend): never {
  const { agentId, topicId, userMessageId } = pending ?? {};
  // Only the pre-write guard of aiChat.sendMessageInServer can offer a handoff.
  // Other callers (including legacy direct writes) still get an ordinary 412.
  const data: SendMessageGatewayHandoff | undefined =
    agentId && topicId && userMessageId
      ? {
          agentId,
          code: 'GATEWAY_REQUIRED',
          engine: 'go-v1',
          topicId,
          userMessageId,
          writeAccepted: false,
        }
      : undefined;
  throw new TRPCError({
    cause: data && { data },
    code: 'PRECONDITION_FAILED',
    message: 'This conversation requires the Go agent gateway.',
  });
}

export function assertLegacyTopic(metadata?: ChatTopicMetadata | null, pending?: PendingSend) {
  if (metadata?.harness === 'go-v1') requiresGateway(pending);
}

/** Use the operation's owner, even after its topic was upgraded. */
export function assertLegacyOperation(operation: {
  id: string;
  metadata?: Record<string, unknown> | null;
}) {
  if (operation.metadata?.loop || operation.id.startsWith('op_go_')) requiresGateway();
}

export async function assertLegacyNewTopic(
  agentModel: Pick<AgentModel, 'getAgentToolPolicy'>,
  agentId?: string | null,
  pending?: Omit<PendingSend, 'agentId'>,
) {
  if (
    agentId &&
    (await agentModel.getAgentToolPolicy(agentId))?.chatConfig?.newTopicHarness === 'go-v1'
  )
    requiresGateway({ ...pending, agentId });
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
