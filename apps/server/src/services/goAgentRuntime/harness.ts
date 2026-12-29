import { runsExternalAgent } from '@lobechat/const';
import type { HarnessChange } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';

import { isAgentRuntimeOpenForNewTopics } from '@/business/server/agent-run/agentRuntimeAccess';
import { AgentModel } from '@/database/models/agent';
import { TopicModel } from '@/database/models/topic';
import { agents, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

/** Who changes an engine. `by` can be read by users: an identifier, never an address. */
export type HarnessActor = Pick<HarnessChange, 'by' | 'source'>;

const refusals = {
  external_agent: 'An external agent runs its own engine.',
  group: 'Group conversations run on the previous engine.',
  not_found: 'The agent or conversation was not found.',
  paused: 'The new engine takes no new conversations at the moment. Try again later.',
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
  enabled: boolean;
}

/**
 * Turn the Go engine on or off for the new topics of an agent, for everyone who uses it. Topics
 * that exist keep their engine. The caller has checked that the actor may edit the agent.
 *
 * It is saved on a server without the engine too, and takes effect once that has one.
 */
export async function setAgentHarness(
  db: LobeChatDatabase,
  { actor, agentId, enabled }: { actor: HarnessActor; agentId: string; enabled: boolean },
): Promise<SetAgentHarnessResult> {
  const agent = (await findAgent(db, agentId)) ?? refuse('not_found');
  const isEnabled = agent.chatConfig?.newTopicHarness === 'go-v1';
  if (
    enabled &&
    !isEnabled &&
    runsExternalAgent({ agencyConfig: agent.agencyConfig, model: agent.model })
  )
    refuse('external_agent');

  const model = new AgentModel(db, agent.userId, agent.workspaceId ?? undefined);
  const [updated] = await model.setNewTopicHarness(
    agentId,
    enabled ? 'go-v1' : 'legacy',
    changeBy(actor),
  );
  // Another request may have made the same change in between.
  const current = updated ?? (await findAgent(db, agentId)) ?? refuse('not_found');
  return {
    agentId,
    change: current.chatConfig?.newTopicHarnessChange,
    changed: !!updated,
    enabled: current.chatConfig?.newTopicHarness === 'go-v1',
  };
}

export interface UpgradeTopicHarnessResult {
  /** `false` when the topic ran on the Go engine already. */
  changed: boolean;
  topicId: string;
  /** Missing for a topic that started on the Go engine. */
  upgrade?: HarnessChange;
}

/**
 * Move an existing topic to the Go engine. It cannot be moved back. A turn that is running ends
 * on its engine, the next one starts on the new one. The caller has checked that the actor may
 * write in the topic.
 *
 * On a server without the engine it is saved, and the topic stays on the previous one until there
 * is one. While the engine takes no new topics it takes no moved ones either: nobody could move
 * them back.
 */
export async function upgradeTopicHarness(
  db: LobeChatDatabase,
  { actor, topicId }: { actor: HarnessActor; topicId: string },
): Promise<UpgradeTopicHarnessResult> {
  const find = async () => {
    const [topic] = await db
      .select()
      .from(topics)
      .where(and(eq(topics.id, topicId), notTrashed(topics.isDeleted)));
    return topic ?? refuse('not_found');
  };
  const unchanged = ({ metadata }: Awaited<ReturnType<typeof find>>) => ({
    changed: false,
    topicId,
    upgrade: metadata?.harnessUpgrade,
  });

  const topic = await find();
  if (topic.metadata?.harness === 'go-v1') return unchanged(topic);
  if (topic.groupId) refuse('group');
  const agent = (topic.agentId && (await findAgent(db, topic.agentId))) || refuse('not_found');
  if (
    runsExternalAgent({
      agencyConfig: agent.agencyConfig,
      model: topic.model ?? agent.model,
    })
  )
    refuse('external_agent');
  if (readGoAgentRuntimeDeployment() && !(await isAgentRuntimeOpenForNewTopics())) refuse('paused');

  const model = new TopicModel(db, topic.userId, topic.workspaceId ?? undefined, undefined, {
    includeShareVisitor: true,
  });
  const [upgraded] = await model.upgradeHarness(topicId, changeBy(actor));
  return upgraded
    ? { changed: true, topicId, upgrade: upgraded.metadata?.harnessUpgrade }
    : unchanged(await find());
}
