/**
 * Whether new topics may start on the Go engine. Topics that are bound to it go on either way.
 * Asked for every new topic of an agent that is set to it, so it answers from memory.
 */
export const isAgentRuntimeOpenForNewTopics = async (): Promise<boolean> => true;

/**
 * Whether new topics are kept off the Go engine only because nobody could read the switch.
 * Nothing decides by it. It tells an outage of the switch from somebody who closed it.
 */
export const isAgentRuntimeSwitchUnreadable = (): boolean => false;
