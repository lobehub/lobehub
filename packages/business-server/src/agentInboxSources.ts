import type { AgentInboxSource } from '@/server/services/agentInbox/types';

/**
 * Where a hosted agent's work comes from besides the runs queued on its operations
 * (`AgentInboxService`). The open-source build has none; a deployment adds its own through its
 * own `@/business/server/...` mapping.
 */
export const agentInboxSources: AgentInboxSource[] = [];
