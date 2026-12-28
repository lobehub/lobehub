import { runsExternalAgent } from '@lobechat/const';
import type { ChatTopicMetadata, SendMessageGatewayHandoff } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { clientUpgradeMessage } from '@/server/services/agentLoop/admissionError';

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
    message: clientUpgradeMessage,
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

type AgentReader = Pick<AgentModel, 'getAgentToolPolicy'>;

/**
 * Whether the previous engine may write into a conversation of this agent. An
 * external agent always runs there, also in a topic bound to Go.
 */
export const legacyRunsAgent = async (agentModel: AgentReader, agentId?: string | null) =>
  !!agentId && runsExternalAgent(await agentModel.getAgentToolPolicy(agentId));

export async function assertLegacyNewTopic(
  agentModel: AgentReader,
  agentId?: string | null,
  pending?: Omit<PendingSend, 'agentId'>,
) {
  if (!agentId) return;
  const agent = await agentModel.getAgentToolPolicy(agentId);
  if (agent?.chatConfig?.newTopicHarness === 'go-v1' && !runsExternalAgent(agent))
    requiresGateway({ ...pending, agentId });
}

/** Old clients can also append directly through createMessage or a batch. */
export async function assertLegacyMessageTargets(
  ctx: { db: LobeChatDatabase; userId: string; workspaceId?: string | null },
  targets: { agentId?: string | null; topicId: string }[],
) {
  if (!targets.length) return;
  const workspaceId = ctx.workspaceId ?? undefined;
  const topics = await new TopicModel(ctx.db, ctx.userId, workspaceId).findByIds([
    ...new Set(targets.map((target) => target.topicId)),
  ]);
  const agentModel = new AgentModel(ctx.db, ctx.userId, workspaceId);
  for (const topic of topics) {
    if (topic.metadata?.harness !== 'go-v1') continue;
    const agentIds = targets
      .filter((target) => target.topicId === topic.id)
      .map((target) => target.agentId ?? topic.agentId);
    for (const agentId of new Set(agentIds))
      if (!(await legacyRunsAgent(agentModel, agentId))) assertLegacyTopic(topic.metadata);
  }
}
