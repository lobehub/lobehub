import {
  type AgentHarnessSetting,
  chooseTopicHarness,
  type HarnessChoice,
  isUndecidedTopic,
  rolloutChange,
  rolloutDraw,
  type RolloutShare,
  roundDrawName,
  type TopicHarnessFacts,
} from '@lobechat/const/harness';
import type { AgentHarness } from '@lobechat/types';
import { and, eq, gt, sql } from 'drizzle-orm';

import type { RoundHarness } from '@/database/models/topic';
import { agents, messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { hasGoHistory } from '@/database/utils/turnBranch';
import { newTopicsClosed, openRollout } from '@/server/modules/GoAgentRuntime/admission';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

/** An agent and its topics, as far as they say something about engines. */
export interface TopicEngineFacts extends TopicHarnessFacts {
  agentId?: string | null;
  /** Needed to draw for the rollout. */
  id?: string;
}

export interface NextEngine {
  /** What the agent and the topic ask for. It stays while the server cannot give it. */
  choice: HarnessChoice;
  /** What the next round runs on. */
  engine: AgentHarness;
  /** Why the round is kept off the engine that was chosen. */
  kept?: 'not_deployed' | 'switch_off' | 'switch_unreadable';
  /**
   * What the round records in its topic. Missing when it is kept off the chosen engine: the
   * choice would be lost otherwise, and it has to come back with the engine.
   */
  round?: RoundHarness;
}

/** The setting of an agent, read by itself because most callers have only its id. */
export const readHarnessSetting = async (
  db: LobeChatDatabase,
  agentId?: string | null,
): Promise<AgentHarnessSetting | undefined> => {
  if (!agentId) return;
  const [agent] = await db
    .select({ chatConfig: agents.chatConfig })
    .from(agents)
    .where(eq(agents.id, agentId));
  return agent?.chatConfig ?? undefined;
};

/** A topic together with the setting of its agent. The caller has checked who asks. */
export const readTopicEngine = async (db: LobeChatDatabase, topicId: string) => {
  const [row] = await db
    .select({
      agentId: topics.agentId,
      createdAt: topics.createdAt,
      groupId: topics.groupId,
      id: topics.id,
      metadata: topics.metadata,
      setting: agents.chatConfig,
    })
    .from(topics)
    .leftJoin(agents, eq(agents.id, topics.agentId))
    .where(eq(topics.id, topicId));
  if (!row) return;
  const { setting, ...topic } = row;
  return { setting: setting ?? undefined, topic };
};

/** Whether the Go engine ran the last round here: a round of the previous one drops the branch. */
const ranOnGo = (metadata: TopicHarnessFacts['metadata']) =>
  !!(metadata as { turnBranch?: unknown } | null | undefined)?.turnBranch;

/** What a round records in a topic that a share brings to the Go engine. */
export const rolloutRound = (share: RolloutShare): RoundHarness => ({
  change: rolloutChange(share),
  harness: 'go-v1',
});

export const roundOf = (choice: HarnessChoice, agentId?: string | null): RoundHarness => ({
  harness: choice.harness,
  ...(choice.by === 'agent' && {
    change: {
      // An agent whose setting has no time was turned off before that was recorded.
      at: choice.at ?? new Date().toISOString(),
      by: agentId ?? '',
      source: 'agent',
      to: choice.harness,
    },
  }),
});

interface Round {
  /** Names the round, the same whenever its request is repeated. */
  key: string;
  /** The message the round answers, if it was named beforehand. */
  userMessageId?: string;
}

export interface Draw {
  hit: boolean;
  percent: number;
}

/**
 * Draws for a round that begins in a topic that exists, unless somebody chose an engine for it or it
 * is on the Go engine already. Whether the topic may draw yet is for `hadRound` to say.
 */
export const drawRound = async (
  topic: TopicEngineFacts,
  setting: AgentHarnessSetting | null | undefined,
  { key }: Round,
): Promise<Draw | undefined> => {
  if (!topic.id || !topic.agentId || !isUndecidedTopic(setting, topic)) return;
  const percent = (await openRollout())['existing-topics'];
  if (percent > 0) return { hit: rolloutDraw(roundDrawName(topic.id, key)) < percent, percent };
};

/**
 * Whether the topic had a round before this one. Until then the draw of its creation holds, and the
 * same round must not draw twice. The answers of a copy are as old as the copy, so they are none.
 */
export const hadRound = async (
  db: LobeChatDatabase,
  topicId: string,
  { userMessageId }: Pick<Round, 'userMessageId'>,
) => {
  const [answer] = await db
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(topics, eq(topics.id, messages.topicId))
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.role, 'assistant'),
        gt(messages.createdAt, topics.createdAt),
        userMessageId ? sql`${messages.parentId} is distinct from ${userMessageId}` : undefined,
      ),
    )
    .limit(1);
  return !!answer;
};

type Judge = (
  topic: TopicEngineFacts,
  options?: {
    /** The setting of the agent, for a caller that learns it only under the lock. */
    setting?: AgentHarnessSetting | null;
    /** For a round in a thread, which has a branch of its own. */
    threadRanOnGo?: boolean;
  },
) => NextEngine;

/**
 * Decides what the next round of a topic runs on, by the setting of its agent. The state of the
 * server is read once, so that the judge can be asked again under the lock of the topic.
 *
 * The emergency switch takes every topic back, but only if somebody closed it. When nobody can
 * read it, topics stay on the engine that ran their last round. The rollout is no matter of this:
 * only a round that begins draws, see `drawRound`, and what it brought is recorded in the topic.
 */
export async function engineJudge(setting?: AgentHarnessSetting | null): Promise<Judge> {
  const closed = await newTopicsClosed();
  return (topic, { setting: given = setting, threadRanOnGo } = {}) => {
    const choice = chooseTopicHarness(given, topic);
    const chosen: NextEngine = {
      choice,
      engine: choice.harness,
      round: roundOf(choice, topic.agentId),
    };
    if (choice.harness !== 'go-v1' || !closed) return chosen;
    if (closed === 'switch_unreadable' && (threadRanOnGo ?? ranOnGo(topic.metadata))) return chosen;
    return { choice, engine: 'legacy', kept: closed };
  };
}

/** `engineJudge` for a topic at hand. Its agent is read unless the caller has its setting. */
export async function nextEngineOf(
  db: LobeChatDatabase,
  topic: TopicEngineFacts,
  { setting, ...options }: Parameters<Judge>[1] = {},
): Promise<NextEngine> {
  const known =
    setting === undefined && !topic.groupId ? await readHarnessSetting(db, topic.agentId) : setting;
  return (await engineJudge(known))(topic, options);
}

/**
 * Whether a send into a topic has to ask the Go engine first: that one runs it, or it may have
 * taken the same send before. `resolveRunEngine` then decides.
 */
export async function concernsGo(db: LobeChatDatabase, topic: TopicEngineFacts, round?: Round) {
  if (!readGoAgentRuntimeDeployment()) return false;
  if (hasGoHistory(topic.metadata)) return true;
  const setting = topic.groupId
    ? undefined
    : ((await readHarnessSetting(db, topic.agentId)) ?? null);
  if ((await nextEngineOf(db, topic, { setting })).engine === 'go-v1') return true;
  return !!round && !!(await drawRound(topic, setting, round))?.hit;
}
