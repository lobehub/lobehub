import { memo } from 'react';

export interface AgentAccountPoolBindingProps {
  agentId: string;
}

/**
 * Binds an agent to a subscription account pool, in the agent's account manager. Nothing in
 * the open-source build, which has no pools.
 *
 * @deprecated Not rendered any more: binding lives in `AccountPoolQuotaPicker`. Kept until
 * downstream overrides of this module are gone.
 */
const AgentAccountPoolBinding = memo<AgentAccountPoolBindingProps>(() => null);

AgentAccountPoolBinding.displayName = 'AgentAccountPoolBinding';

export default AgentAccountPoolBinding;
