/**
 * Whether the Go engine builds the first model request of a turn by itself, instead of getting it
 * from this server. Either way the model is asked the same. Asked once for each turn, when it is
 * accepted, so it answers from memory.
 */
export const isFirstRequestLeftToAgentRuntime = async (): Promise<boolean> => false;
