import { runsExternalAgent } from '@lobechat/const';
import {
  agentHarnessMode,
  type AgentHarnessSetting,
  isUndecidedTopic,
  lastAllTopicsChange,
} from '@lobechat/const/harness';
import { isGoOperation } from '@lobechat/const/operationId';
import type {
  AgentHarness,
  AgentHarnessMode,
  HarnessChange,
  TopicHarnessChange,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';

import { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import { LIVE_OPERATION_STATUSES } from '@/database/models/topic/runningOperation';
import { agentOperations, agents, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { newTopicsClosed } from '@/server/modules/GoAgentRuntime/admission';

import { nextEngineOf } from './nextEngine';

/** Who changes an engine. `by` can be read by users: an identifier, never an address. */
export type HarnessActor = Pick<HarnessChange, 'by' | 'source'>;

const refusals = {
  external_agent: 'An external agent runs its own engine.',
  group: 'Group conversations run on the previous engine.',
  not_found: 'The agent or conversation was not found.',
} as const;

export type HarnessChangeRefusal = keyof typeof refusals;

export class HarnessChangeError extends TRPCError {
  constructor(readonly reason: HarnessChangeRefusal) {
    super({
      cause: { data: { code: 'HarnessChangeRefused', reason } } as unknown as Error,
      code: reason === 'not_found' ? 'NOT_FOUND' : 'PRECONDITION_FAILED',
      message: refusals[reason],
    });
  }
}

const refuse = (reason: HarnessChangeRefusal): never => {
  throw new HarnessChangeError(reason);
};

const changeBy = ({ by, source }: HarnessActor): HarnessChange => ({
  at: new Date().toISOString(),
  by,
  source,
});

const findAgent = async (db: LobeChatDatabase, agentId: string) => {
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), notTrashed(agents.isDeleted)));
  return agent;
};

export interface SetAgentHarnessResult {
  agentId: string;
  /** The change that led to the current setting. Missing when it was never changed. */
  change?: HarnessChange;
  /** `false` when the agent was set that way already. */
  changed: boolean;
  /** Whether new topics use the Go engine. */
  enabled: boolean;
  mode: AgentHarnessMode;
}

/** Whoever knows only on and off: a client from before there were three options, or Develop Center. */
type AgentHarnessRequest = { enabled: boolean } | { mode: AgentHarnessMode };

/**
 * Choose which engine the topics of an agent use, for everyone who uses it. The caller has checked
 * that the actor may edit the agent.
 *
 * An "always" option also moves the topics that exist, from their next round on. Nothing is written
 * in them: `chooseTopicHarness` compares the time of this change with that of their own. So the
 * same option can be chosen again, to take along the topics that were switched by themselves since.
 *
 * It is saved on a server without the engine too, and takes effect once that has one.
 */
export async function setAgentHarness(
  db: LobeChatDatabase,
  { actor, agentId, ...request }: { actor: HarnessActor; agentId: string } & AgentHarnessRequest,
): Promise<SetAgentHarnessResult> {
  const agent = (await findAgent(db, agentId)) ?? refuse('not_found');
  const isNamed = 'mode' in request;
  const mode = isNamed ? request.mode : request.enabled ? 'new-topics' : 'always-old';
  if (
    mode !== 'always-old' &&
    agent.chatConfig?.newTopicHarness !== 'go-v1' &&
    runsExternalAgent({ agencyConfig: agent.agencyConfig, model: agent.model })
  )
    refuse('external_agent');

  const model = new AgentModel(db, agent.userId, agent.workspaceId ?? undefined);
  const [updated] = await model.setHarnessMode(agentId, mode, changeBy(actor), {
    restate: isNamed,
  });
  // Another request may have made the same change in between.
  const { chatConfig } = updated ?? (await findAgent(db, agentId)) ?? refuse('not_found');
  return {
    agentId,
    change: chatConfig?.newTopicHarnessChange,
    changed: !!updated,
    enabled: chatConfig?.newTopicHarness === 'go-v1',
    mode: agentHarnessMode(chatConfig) ?? mode,
  };
}

export interface TopicHarnessState {
  /** The last change. Missing in a topic that has the engine it was created with. */
  change?: TopicHarnessChange;
  /** The engine of the last round, or the one the topic was created with. */
  engine: AgentHarness;
  /**
   * The engine that was chosen for the next round, by the agent or in the topic. The round may
   * still be kept off it, see `paused`.
   */
  nextEngine: AgentHarness;
  /** Somebody closed the emergency switch: every round uses the previous engine until it is opened. */
  paused: boolean;
  topicId: string;
  /**
   * The rounds that are not over and run on another engine than the next one will. They are not
   * moved, but whoever does not want to wait for them can stop them.
   */
  waitingFor: string[];
}

const findTopic = async (db: LobeChatDatabase, topicId: string) => {
  const [topic] = await db
    .select()
    .from(topics)
    .where(and(eq(topics.id, topicId), notTrashed(topics.isDeleted)));
  return topic ?? refuse('not_found');
};
type Topic = Awaited<ReturnType<typeof findTopic>>;

const modelOf = (db: LobeChatDatabase, { userId, workspaceId }: Topic) =>
  new TopicModel(db, userId, workspaceId ?? undefined, undefined, { includeShareVisitor: true });

/** The rounds of a topic and its threads that are not over, whoever started them. */
export async function liveRounds(db: LobeChatDatabase, topic: Topic) {
  const model = modelOf(db, topic);
  const candidates = await db
    .select({ id: agentOperations.id, userId: agentOperations.userId })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.topicId, topic.id),
        isNull(agentOperations.parentOperationId),
        inArray(agentOperations.status, [...LIVE_OPERATION_STATUSES] as never[]),
      ),
    )
    .orderBy(desc(agentOperations.createdAt))
    .limit(20);
  const alive = await Promise.all(
    candidates.map(({ id }) =>
      model.isRunningOperationAlive(db, {
        assistantMessageId: '',
        ...(isGoOperation(id) && { engine: 'go-v1' as const }),
        operationId: id,
      }),
    ),
  );
  return candidates.filter((_, index) => alive[index]);
}

async function stateOf(
  db: LobeChatDatabase,
  topic: Topic,
  setting?: AgentHarnessSetting | null,
): Promise<TopicHarnessState> {
  const [{ choice, engine }, rounds, closed] = await Promise.all([
    nextEngineOf(db, topic, { setting }),
    liveRounds(db, topic),
    newTopicsClosed(),
  ]);
  return {
    change: topic.metadata?.harnessUpgrade,
    engine: topic.metadata?.harness ?? 'legacy',
    nextEngine: choice.harness,
    paused: closed === 'switch_off',
    topicId: topic.id,
    waitingFor: rounds
      .map(({ id }) => id)
      .filter((id) => isGoOperation(id) !== (engine === 'go-v1')),
  };
}

export const readTopicHarness = async (db: LobeChatDatabase, topicId: string) =>
  stateOf(db, await findTopic(db, topicId));

/**
 * Switch a topic between the engines, from its next round on. A round that is not over ends on its
 * engine: a late answer of a device, an approval or a child belongs to it. The caller has checked
 * that the actor may write in the topic.
 *
 * It is saved while the engine is missing or the emergency switch is closed, and counts once the
 * engine is back.
 */
export async function switchTopicHarness(
  db: LobeChatDatabase,
  { actor, engine, topicId }: { actor: HarnessActor; engine: AgentHarness; topicId: string },
): Promise<TopicHarnessState & { changed: boolean }> {
  const topic = await findTopic(db, topicId);
  const agent = topic.agentId ? await findAgent(db, topic.agentId) : undefined;
  if (engine === 'go-v1') {
    if (topic.groupId) refuse('group');
    if (!agent) refuse('not_found');
    if (
      runsExternalAgent({
        agencyConfig: agent!.agencyConfig,
        model: topic.model ?? agent!.model,
      })
    )
      refuse('external_agent');
  }
  const setting = agent?.chatConfig ?? null;
  const { choice } = await nextEngineOf(db, topic, { setting });
  // Nobody chose for a topic of the rollout, or for one it may still bring. To ask for the engine it
  // has is a choice then, and keeps the rollout off it.
  const isOpen = choice.by === 'rollout' || isUndecidedTopic(setting, topic);
  if (choice.harness === engine && !isOpen)
    return { ...(await stateOf(db, topic, setting)), changed: false };

  // The latest choice counts, and this one is made now, whatever the clock of the server that
  // changed the agent said.
  const last = Date.parse(lastAllTopicsChange(setting)?.at ?? '');
  const at = new Date(Math.max(Date.now(), Number.isFinite(last) ? last + 1 : 0)).toISOString();
  const [switched] = await modelOf(db, topic).switchHarness(topicId, engine, {
    ...changeBy(actor),
    at,
  });
  const state = await stateOf(db, switched ?? (await findTopic(db, topicId)), setting);
  return { ...state, changed: !!switched };
}
