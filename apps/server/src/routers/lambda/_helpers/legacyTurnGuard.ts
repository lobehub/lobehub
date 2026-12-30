import { runsExternalAgent } from '@lobechat/const';
import { isGoOperation } from '@lobechat/const/operationId';
import type {
  ChatTopicMetadata,
  ConversationMode,
  SendMessageGatewayHandoff,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { opensOnGo, servesGo } from '@/database/utils/agentEngine';
import { hasGoHistory } from '@/database/utils/turnBranch';
import {
  clientUpgradeMessage,
  GoAgentRuntimeRefusedError,
} from '@/server/services/goAgentRuntime/admissionError';
import {
  engineJudge,
  nextEngineOf,
  readTopicEngine,
} from '@/server/services/goAgentRuntime/nextEngine';
import { countRolloutFallback } from '@/server/utils/agentRuntimeHostObservation';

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

/** Use the operation's owner, even after its topic was switched. */
export function assertLegacyOperation(operation: {
  id: string;
  metadata?: Record<string, unknown> | null;
}) {
  if (operation.metadata?.turn || isGoOperation(operation.id)) requiresGateway();
}

type AgentReader = Pick<AgentModel, 'getAgentToolPolicy'>;

/**
 * Whether the previous engine may write into a conversation of this agent. An
 * external agent always runs there, also in a topic of the Go engine.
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
 * Whether a caller that runs the agent itself has to leave the next round of a topic to the Go
 * engine. A caller that cannot follow that engine keeps a topic only the agent wants to move, and
 * every caller one that the rollout brought: nobody chose that engine, so a round it cannot have is
 * no reason to refuse the message. Such a round brings no topic there either.
 */
const goTakesNext = async (db: LobeChatDatabase, topicId: string, canFollow: boolean) => {
  if (!servesGo()) return;
  const stored = await readTopicEngine(db, topicId);
  if (!stored) return;
  const judge = await engineJudge(stored.setting);
  return (metadata: ChatTopicMetadata | null) => {
    const next = judge({ ...stored.topic, metadata });
    // The same as in `resolveRunEngine`. A topic somebody switched is taken before its first Go round.
    const isMovedByAgent = next.choice.by === 'agent' && metadata?.harness !== 'go-v1';
    const isBrought = next.choice.by === 'rollout';
    const isKept = next.engine === 'go-v1' && (isBrought || (isMovedByAgent && !canFollow));
    return {
      isBrought: isKept && isBrought,
      // A topic that is kept off the engine must not say that it is on it.
      round: isKept ? undefined : next.round,
      takes: next.engine === 'go-v1' && !isKept,
    };
  };
};

/**
 * Refuse a run whose caller drives it and reads its answer, in a topic somebody chose the Go engine
 * for. One that only its agent or the rollout moves stays on the previous engine for this round.
 */
export async function assertLegacyTopic(db: LobeChatDatabase, topicId: string) {
  const judge = await goTakesNext(db, topicId, false);
  if (!judge) return;
  const stored = await readTopicEngine(db, topicId);
  if (judge(stored?.topic.metadata ?? null).takes)
    throw new GoAgentRuntimeRefusedError(
      'This API cannot continue a conversation that uses the new agent engine.',
    );
}

interface LegacyRound {
  /** The agent that answers. One that runs itself may write in every topic. */
  agentId?: string | null;
  clientCapabilities?: readonly string[];
  fallback: ConversationMode;
  pending?: PendingSend;
  threadId?: string | null;
}

/**
 * Begin a round that the client runs and writes itself, which makes it one of the previous engine.
 * Refused before anything is written when the Go engine has the next round, or still works on the
 * one before. Otherwise the topic leaves that engine. Returns the mode of the conversation.
 */
export async function beginLegacyRound(
  ctx: GuardContext,
  topicId: string,
  { agentId, clientCapabilities, fallback, pending, threadId }: LegacyRound,
): Promise<ConversationMode> {
  const topicModel = new TopicModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined);
  const canFollow = !!clientCapabilities?.includes('go-v1');
  const judge = await goTakesNext(ctx.db, topicId, canFollow);

  let next: ReturnType<NonNullable<typeof judge>> | undefined;
  let knowsGo = false;
  let isRefused = false;
  const resolve = (isForced = false) =>
    topicModel.resolveConversationMode(topicId, fallback, (metadata) => {
      next = judge?.(metadata);
      knowsGo = hasGoHistory(metadata);
      isRefused = !isForced && !!next?.takes;
      if (isRefused) requiresGateway(pending);
    });
  const runsItself = () =>
    legacyRunsAgent(new AgentModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined), agentId);

  let mode: ConversationMode;
  try {
    mode = await resolve();
  } catch (error) {
    // Only a topic of the Go engine pays for these reads.
    if (!isRefused) throw error;
    if (await runsItself()) return resolve(true);
    // Nothing has been said in it, so a client without that engine can still have it.
    if (canFollow || (await topicModel.releaseUnusedHarness(topicId)).length === 0) throw error;
    return resolve(true);
  }

  if (next?.isBrought) countRolloutFallback('client_run');
  if (!knowsGo) return mode;
  const held = await topicModel.leaveGo(topicId, next?.round);
  if (servesGo() && held.includes(threadId ?? null) && !(await runsItself()))
    requiresGateway(pending);
  return mode;
}

/** A topic of the Go engine, or one it still keeps something about. */
type GoTopic = Awaited<ReturnType<TopicModel['findGuardedTopics']>>[number];

/**
 * The topics among these that the Go engine knows. Like `assertCreatorTopicTargets` it refuses a
 * visitor's topic, with the same read, as it runs before every message a client writes itself.
 */
export async function readGoTopics(ctx: GuardContext, topicIds: string[]): Promise<GoTopic[]> {
  const topics = await new TopicModel(
    ctx.db,
    ctx.userId,
    ctx.workspaceId ?? undefined,
  ).findGuardedTopics([...new Set(topicIds)]);
  assertNoVisitorTargets(
    topics.filter((topic) => topic.visitor).map((topic) => topic.id),
    'topic',
  );
  return topics;
}

/**
 * Old clients can also append directly through createMessage or a batch, and so does a client while
 * it runs a round. A round of the previous engine that is under way goes on, whatever was chosen
 * since: it left no branch, so there is nothing its messages could get in the way of.
 */
export async function assertLegacyMessageTargets(
  ctx: GuardContext,
  targets: { agentId?: string | null; threadId?: string | null; topicId?: string | null }[],
) {
  const topics = await readGoTopics(
    ctx,
    targets.flatMap((target) => target.topicId ?? []),
  );
  const agentModel = new AgentModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined);
  const topicModel = new TopicModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined);
  for (const topic of topics) {
    // The rows of an agent that runs itself do not concern the engine of the topic.
    const own: typeof targets = [];
    for (const target of targets)
      if (
        target.topicId === topic.id &&
        !(await legacyRunsAgent(agentModel, target.agentId ?? topic.agentId))
      )
        own.push(target);
    if (own.length === 0) continue;

    const next = await nextEngineOf(ctx.db, topic);
    if (next.engine === 'go-v1') {
      if (topic.hasBranch || !topic.hasMessages) requiresGateway();
      continue;
    }
    if (!topic.hasBranch && (!next.round || next.round.harness === topic.metadata?.harness))
      continue;
    const held = await topicModel.leaveGo(topic.id, next.round);
    if (servesGo() && own.some(({ threadId }) => held.includes(threadId ?? null)))
      requiresGateway();
  }
}
