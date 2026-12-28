import type { LobeChatDatabase } from '@/database/type';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import type { RunAgent } from '@/server/services/aiAgent/pipeline/runInit';

import { ClientRelayUnavailable } from '../admissionError';

/** The engine only sends requests from the server, so a turn cannot use a model of the client. */
export async function requireServerProvider(
  owner: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  provider: string,
  shareGate: RunAgent['shareGate'],
) {
  // A visitor runs on what the owner's server can reach.
  if (!shareGate && (await resolveProviderRelay({ ...owner, provider })))
    throw new ClientRelayUnavailable();
}
