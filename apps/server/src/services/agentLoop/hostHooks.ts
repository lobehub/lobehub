import { type AgentHook, hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { getServerHooks } from '@/server/services/agentRuntime/hooks/serverHooks';
import { isQueueAgentRuntimeEnabled } from '@/server/services/queue/impls';

/** Hooks without a webhook only live in this process, as for the previous engine. */
export function registerLocalHooks(turnId: string, hooks?: AgentHook[]) {
  if (hooks?.length && !isQueueAgentRuntimeEnabled() && !hookDispatcher.hasHooks(turnId))
    hookDispatcher.register(turnId, hooks);
}

export const hasServerHook = (type: AgentHook['type']) =>
  getServerHooks().some((hook) => hook.type === type);
