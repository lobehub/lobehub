import type { LobeChatDatabase } from '@/database/type';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import type { RunAgent } from '@/server/services/aiAgent/pipeline/runInit';

import { ClientRelayUnavailable } from '../admissionError';

/** Whether only the client of the user reaches the model. A visitor runs on what the server can. */
export const needsClientRelay = async (
  owner: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  provider: string,
  shareGate: RunAgent['shareGate'],
) => !shareGate && !!(await resolveProviderRelay({ ...owner, provider }));

/** The engine only sends requests from the server, so a turn cannot use a model of the client. */
export async function requireServerProvider(...request: Parameters<typeof needsClientRelay>) {
  if (await needsClientRelay(...request)) throw new ClientRelayUnavailable();
}
