import { runsExternalAgent } from '@lobechat/const';
import { isGoOperation } from '@lobechat/const/operationId';
import type { ChatTopicMetadata, SendMessageGatewayHandoff } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { lacksGo, opensOnGo, servesGo } from '@/database/utils/agentEngine';
import { clientUpgradeMessage } from '@/server/services/goAgentRuntime/admissionError';

import { assertNoVisitorTargets } from './shareVisitorTargetGuard';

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
  // The previous engine has every conversation on a server without the other.
  if (metadata?.harness === 'go-v1' && !lacksGo()) requiresGateway(pending);
}

/** Use the operation's owner, even after its topic was upgraded. */
export function assertLegacyOperation(operation: {
  id: string;
  metadata?: Record<string, unknown> | null;
}) {
  if (operation.metadata?.turn || isGoOperation(operation.id)) requiresGateway();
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
  // Asked before every new conversation, so nothing is read without that engine.
  if (!agentId || !servesGo()) return;
  if (opensOnGo(await agentModel.getAgentToolPolicy(agentId)))
    requiresGateway({ ...pending, agentId });
}

type GuardContext = { db: LobeChatDatabase; userId: string; workspaceId?: string | null };

/**
 * The Go topics among these, as far as this server has that engine. Like `assertCreatorTopicTargets` it refuses a
 * visitor's topic, with the same read, as it runs before every message a client
 * writes itself.
 */
export async function readGoTopics(ctx: GuardContext, topicIds: string[]) {
  const topics = await new TopicModel(
    ctx.db,
    ctx.userId,
    ctx.workspaceId ?? undefined,
  ).findGuardedTopics([...new Set(topicIds)]);
  assertNoVisitorTargets(
    topics.filter((topic) => topic.visitor).map((topic) => topic.id),
    'topic',
  );
  return lacksGo() ? [] : topics;
}

/** Old clients can also append directly through createMessage or a batch. */
export async function assertLegacyMessageTargets(
  ctx: GuardContext,
  targets: { agentId?: string | null; topicId: string }[],
) {
  const topics = await readGoTopics(
    ctx,
    targets.map((target) => target.topicId),
  );
  const agentModel = new AgentModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined);
  for (const topic of topics) {
    const agentIds = targets
      .filter((target) => target.topicId === topic.id)
      .map((target) => target.agentId ?? topic.agentId);
    for (const agentId of new Set(agentIds))
      if (!(await legacyRunsAgent(agentModel, agentId))) requiresGateway();
  }
}
