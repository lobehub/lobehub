import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { LobeChatDatabase } from '@lobechat/database';

import { mirrorInterventionsToChannel as mirror } from '@/server/services/channel/interventionAsk';

/**
 * Follows the questions a run asks into the conversation it answers. Best-effort: the run's own
 * topic keeps working whatever happens here.
 */
export const mirrorInterventionsToChannel = (
  db: LobeChatDatabase,
  params: { events: AgentStreamEvent[]; operationId: string; topicId: string },
): Promise<void> => mirror(db, params);
