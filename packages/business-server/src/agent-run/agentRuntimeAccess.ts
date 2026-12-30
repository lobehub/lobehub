import { type HarnessRollout, NO_ROLLOUT } from '@lobechat/const/harness';

/**
 * Whether rounds may use the Go engine. When somebody closed it, all topics use the previous engine
 * from their next round on, and come back once it is open again.
 * Asked for every round of a topic that is meant for that engine, so it answers from memory.
 */
export const isAgentRuntimeOpenForNewTopics = async (): Promise<boolean> => true;

/**
 * Whether rounds are kept off the Go engine only because nobody could read the switch. Then no new
 * topic starts on it, but topics whose last round ran there stay.
 */
export const isAgentRuntimeSwitchUnreadable = (): boolean => false;

/**
 * How many of the topics nobody chose an engine for get the Go engine. Set together with the switch
 * and read with it, so this is only asked after `isAgentRuntimeOpenForNewTopics`, and answers from
 * the same memory. Unset or unreadable shares bring no topic; those that were brought stay.
 */
export const agentRuntimeRollout = (): HarnessRollout => NO_ROLLOUT;
