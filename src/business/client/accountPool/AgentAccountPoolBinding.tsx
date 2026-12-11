import { memo } from 'react';

export interface AgentAccountPoolBindingProps {
  agentId: string;
}

/**
 * Binds an agent to a subscription account pool, in the agent's account manager. Nothing in
 * the open-source build, which has no pools.
 */
const AgentAccountPoolBinding = memo<AgentAccountPoolBindingProps>(() => null);

AgentAccountPoolBinding.displayName = 'AgentAccountPoolBinding';

export default AgentAccountPoolBinding;
