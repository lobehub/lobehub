import { runsExternalAgent } from '@lobechat/const';
import { isGoOperation } from '@lobechat/const/operationId';
import type {
  ChatTopicMetadata,
  ConversationMode,
  SendMessageGatewayHandoff,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { AgentModel } from '@/database/models/agent';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { LIVE_OPERATION_STATUSES } from '@/database/models/topic/runningOperation';
import type { LobeChatDatabase } from '@/database/type';
import { opensOnGo, servesGo } from '@/database/utils/agentEngine';
import { hasGoHistory, hasTurnBranch } from '@/database/utils/turnBranch';
import { knowsGoEngine } from '@/server/modules/GoAgentRuntime/clientCapabilities';
import {
  clientUpgradeMessage,
  GoAgentRuntimeRefusedError,
  roundUnderWayMessage,
} from '@/server/services/goAgentRuntime/admissionError';
import {
  engineJudge,
  type NextEngine,
  nextEngineOf,
  readTopicEngine,
} from '@/server/services/goAgentRuntime/nextEngine';
import { countRolloutFallback } from '@/server/utils/agentRuntimeHostObservation';

import { assertNoVisitorTargets } from './shareVisitorTargetGuard';

type PendingSend = Partial<
  Pick<SendMessageGatewayHandoff, 'agentId' | 'topicId' | 'userMessageId'>
>;

/**
 * How a client that knows the gateway takes a send there. Only the pre-write guard of
 * `aiChat.sendMessageInServer` can name one.
 */
const handoffOf = ({ agentId, topicId, userMessageId }: PendingSend = {}):
  SendMessageGatewayHandoff | undefined =>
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

function requiresGateway(pending?: PendingSend, message = clientUpgradeMessage): never {
  const data = handoffOf(pending);
  throw new TRPCError({ cause: data && { data }, code: 'PRECONDITION_FAILED', message });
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

/** Reads what decides the next round of a topic, to be asked again under the lock of the topic. */
const nextRoundJudge = async (db: LobeChatDatabase, topicId: string) => {
  if (!servesGo()) return;
  const stored = await readTopicEngine(db, topicId);
  if (!stored) return;
  const judge = await engineJudge(stored.setting);
  return {
    judge: (metadata: ChatTopicMetadata | null) => judge({ ...stored.topic, metadata }),
    metadata: stored.topic.metadata ?? null,
  };
};

/**
 * Refuse a run whose caller drives it and reads its answer, in a topic somebody chose the Go engine
 * for. One that only its agent or the rollout moves stays on the previous engine for this round.
 */
export async function assertLegacyTopic(db: LobeChatDatabase, topicId: string) {
  const topic = await nextRoundJudge(db, topicId);
  if (!topic) return;
  const { choice, engine } = topic.judge(topic.metadata);
  if (engine !== 'go-v1' || choice.by === 'rollout') return;
  // The same as in `resolveRunEngine`. A topic somebody switched is taken before its first Go round.
  if (choice.by === 'agent' && topic.metadata?.harness !== 'go-v1') return;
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
 * Begin a round that the client runs and writes itself. The Go engine cannot have it, so a topic of
 * that engine is without it for this round and keeps its choice: the next round that is sent through
 * the gateway runs there and reads the messages of this one.
 *
 * Refused before anything is written while a turn of the Go engine is not over, and when the client
 * knows how to send through the gateway instead. Returns the mode of the conversation.
 */
export async function beginLegacyRound(
  ctx: GuardContext,
  topicId: string,
  { agentId, clientCapabilities, fallback, pending, threadId }: LegacyRound,
): Promise<ConversationMode> {
  const topicModel = new TopicModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined);
  const handsOver = knowsGoEngine(clientCapabilities) && !!handoffOf(pending);
  const topic = await nextRoundJudge(ctx.db, topicId);

  let next: NextEngine | undefined;
  let knowsGo = false;
  let isHandedOver = false;
  const resolve = (isForced = false) =>
    topicModel.resolveConversationMode(topicId, fallback, (metadata) => {
      next = topic?.judge(metadata);
      knowsGo = hasGoHistory(metadata);
      isHandedOver = !isForced && handsOver && next?.engine === 'go-v1';
      if (isHandedOver) requiresGateway(pending);
    });
  const runsItself = () =>
    legacyRunsAgent(new AgentModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined), agentId);

  let mode: ConversationMode;
  try {
    mode = await resolve();
  } catch (error) {
    // Only a topic of the Go engine pays for the read of the agent.
    if (!isHandedOver || !(await runsItself())) throw error;
    return resolve(true);
  }

  const isKept = next?.engine === 'go-v1';
  if (isKept ? await runsItself() : !knowsGo) return mode;
  // A topic that is kept off the engine must not say that this round ran on it, or lose the choice.
  const held = await topicModel.leaveGo(topicId, isKept ? undefined : next?.round);
  if (servesGo() && held.includes(threadId ?? null) && (isKept || !(await runsItself())))
    requiresGateway(pending, roundUnderWayMessage);
  if (isKept) countRolloutFallback('client_run');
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

interface MessageTarget {
  agentId?: string | null;
  role?: string;
  threadId?: string | null;
  topicId?: string | null;
}

/**
 * Clients also append directly through createMessage or a batch: while they run a round, and older
 * ones to begin it. The same rule applies as in {@link beginLegacyRound}. A round of the previous
 * engine that is under way goes on, whatever was chosen since: it left no branch, so there is
 * nothing its messages could get in the way of.
 */
export async function assertLegacyMessageTargets(ctx: GuardContext, targets: MessageTarget[]) {
  const topics = await readGoTopics(
    ctx,
    targets.flatMap((target) => target.topicId ?? []),
  );
  const agentModel = new AgentModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined);
  const topicModel = new TopicModel(ctx.db, ctx.userId, ctx.workspaceId ?? undefined);
  for (const topic of topics) {
    // The rows of an agent that runs itself do not concern the engine of the topic.
    const own: MessageTarget[] = [];
    for (const target of targets)
      if (
        target.topicId === topic.id &&
        !(await legacyRunsAgent(agentModel, target.agentId ?? topic.agentId))
      )
        own.push(target);
    if (own.length === 0) continue;

    const next = await nextEngineOf(ctx.db, topic);
    const isKept = next.engine === 'go-v1';
    const round = isKept ? undefined : next.round;
    if (topic.hasBranch || (round && round.harness !== topic.metadata?.harness)) {
      // A tool result begins nothing. Where the Go engine ran since, its round has been overtaken.
      if (
        isKept &&
        hasTurnBranch(topic.metadata) &&
        own.some(({ role, threadId }) => role === 'tool' && !threadId)
      )
        requiresGateway(undefined, roundUnderWayMessage);
      const held = await topicModel.leaveGo(topic.id, round);
      if (servesGo() && own.some(({ threadId }) => held.includes(threadId ?? null)))
        requiresGateway(undefined, roundUnderWayMessage);
    }
    // The first write of a round is the one that finds a branch, or no message yet.
    if (isKept && (topic.hasBranch || !topic.hasMessages)) countRolloutFallback('client_run');
  }
}

/**
 * A client that runs its rounds itself also decides on a tool call by writing to its row. A turn of
 * the Go engine that is not over never learns of such a decision and would wait for ever, so the
 * row stays as it is and the client is told that the turn is not over.
 */
export async function assertUnheld(ctx: GuardContext, toolMessageId: string) {
  if (!servesGo()) return;
  const workspaceId = ctx.workspaceId ?? undefined;
  const plugin = await new MessageModel(ctx.db, ctx.userId, workspaceId).findMessagePlugin(
    toolMessageId,
  );
  const operationId = plugin?.intervention?.operationId;
  if (!operationId || !isGoOperation(operationId)) return;
  const operation = await new AgentOperationModel(ctx.db, ctx.userId, workspaceId).findById(
    operationId,
  );
  if (operation && LIVE_OPERATION_STATUSES.has(operation.status))
    requiresGateway(undefined, roundUnderWayMessage);
}
