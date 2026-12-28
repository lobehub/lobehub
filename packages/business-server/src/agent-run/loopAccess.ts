/**
 * Whether new topics may start on the Go engine. Topics that are bound to it go on either way.
 * Asked for every new topic of an agent that is set to it, so it answers from memory.
 */
export const isLoopOpenForNewTopics = async (): Promise<boolean> => true;
