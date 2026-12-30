import type {
  AgentHarness,
  AgentHarnessMode,
  ChatTopicMetadata,
  LobeAgentChatConfig,
} from '@lobechat/types';

/** What an agent says about engines. Only its own interface writes these fields. */
export type AgentHarnessSetting = Pick<
  LobeAgentChatConfig,
  'allTopicsHarnessChange' | 'harnessForAllTopics' | 'newTopicHarness' | 'newTopicHarnessChange'
>;

/** What a topic says about engines. */
export interface TopicHarnessFacts {
  createdAt?: Date | number | string | null;
  groupId?: string | null;
  metadata?: Pick<ChatTopicMetadata, 'harness' | 'harnessUpgrade'> | null;
}

export interface HarnessChoice {
  /** When the choice was made. Missing when nobody recorded it. */
  at?: string;
  /**
   * Whether the setting of the agent decided, or the topic itself. `rollout`: nobody chose, the
   * topic was brought to the engine by the share of topics that get it.
   */
  by: 'agent' | 'rollout' | 'topic';
  harness: AgentHarness;
}

const timeOf = (at: Date | number | string | null | undefined) => {
  const time = at === null || at === undefined ? Number.NaN : new Date(at).getTime();
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
};

const isoOf = (at: Date | number | string | null | undefined) => {
  const time = timeOf(at);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
};

/**
 * Which of the three options an agent has, undefined when nobody chose one. That is not
 * `always-old`: its topics use the previous engine as well, but take part in the rollout, see
 * `./rollout`.
 */
export const agentHarnessMode = (
  setting?: AgentHarnessSetting | null,
): AgentHarnessMode | undefined => {
  if (setting?.newTopicHarness === 'go-v1')
    return setting.harnessForAllTopics ? 'always-new' : 'new-topics';
  if (setting?.newTopicHarness || setting?.newTopicHarnessChange || setting?.allTopicsHarnessChange)
    return 'always-old';
};

/** The last time an agent decided for all of its topics, also when it no longer does. */
export const lastAllTopicsChange = (
  setting?: AgentHarnessSetting | null,
): { at?: string; to: AgentHarness } | undefined => {
  if (!setting) return;
  if (setting.allTopicsHarnessChange) return setting.allTopicsHarnessChange;
  // Agents that were turned off before there were three options.
  if (setting.newTopicHarness === 'legacy')
    return { at: setting.newTopicHarnessChange?.at, to: 'legacy' };
};

/**
 * The engine a topic is meant to use for its next round. The server, the clients, the CLI and
 * Channel all ask this function: `topic.metadata.harness` only says what the last round used, and
 * a change of the agent does not touch its topics.
 *
 * It says nothing about whether the new engine can take the round. A deployment without it, a
 * closed switch or a request it does not support keep a topic on the previous one, see
 * `resolveRunEngine` on the server.
 *
 * Develop Center has a copy of it. `cases.json` tests both.
 */
export const chooseTopicHarness = (
  agent: AgentHarnessSetting | null | undefined,
  { createdAt, groupId, metadata }: TopicHarnessFacts,
): HarnessChoice => {
  // Nobody chooses for a group: its supervisor has only the previous engine, where every group is.
  if (groupId) return { by: 'topic', harness: metadata?.harness ?? 'legacy' };

  const last = metadata?.harnessUpgrade;
  const ofTopic: HarnessChoice = last
    ? {
        at: last.at,
        by: last.source === 'rollout' ? 'rollout' : 'topic',
        harness: last.to ?? 'go-v1',
      }
    : { at: isoOf(createdAt), by: 'topic', harness: metadata?.harness ?? 'legacy' };

  const change = lastAllTopicsChange(agent);
  if (!change) return ofTopic;
  const ofAgent: HarnessChoice = {
    ...(change.at && { at: change.at }),
    by: 'agent',
    harness: change.to,
  };

  // An agent that decides for all topics leaves out only those that were switched since. Neither
  // the engine a topic was created with nor one the agent or the rollout brought is such a switch.
  const decidesForAll = agentHarnessMode(agent) !== 'new-topics';
  if (decidesForAll && (!last || last.source === 'agent' || last.source === 'rollout'))
    return ofAgent;

  // The latest wins. This line is the whole rule: to let one side always win, change it here.
  return timeOf(ofTopic.at) > timeOf(ofAgent.at) ? ofTopic : ofAgent;
};

/**
 * Ends the message of a send the Go engine cannot take, for everyone who only shows that message.
 * The web app replaces it by a button.
 */
export const SWITCH_TO_PREVIOUS_HINT =
  'You can also switch this conversation to the previous engine.';

export * from './rollout';
