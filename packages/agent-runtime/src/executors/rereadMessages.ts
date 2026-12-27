import type { AgentRuntimeHost, QueryMessagesInput, QueryMessagesOptions } from '../transport';
import type { AgentState } from '../types';
import { hasNonPersistedMessage, mergePersistedMessages } from '../utils/messagePersistence';
import { getRunIdentity } from '../utils/runRows';

/**
 * Read the conversation back for `state.messages` after a step wrote to it. The
 * only way an executor may replace the list: a run holding a message that is not
 * in the database keeps its list and takes over just the rows it lacks.
 */
export const rereadMessages = async (
  host: AgentRuntimeHost,
  state: AgentState,
  params: QueryMessagesInput,
  ...options: [QueryMessagesOptions?]
): Promise<AgentState['messages']> => {
  if (!hasNonPersistedMessage(state.messages))
    return host.transports.messages.query(params, ...options);

  const rows = await host.transports.messages.query(params, {
    ...options[0],
    flatten: false,
  });
  return mergePersistedMessages(state.messages, rows, getRunIdentity(state));
};
