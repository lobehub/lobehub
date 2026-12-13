import { memo } from 'react';

export interface AgentAccountPoolCardProps {
  agentId: string;
  /** The agent's heterogeneous provider type, e.g. `claude-code`. */
  providerType: string;
}

/**
 * The agent's subscription account pool on its environment settings: which pool it runs on
 * and the accounts behind it. Nothing in the open-source build, which has no pools.
 */
const AgentAccountPoolCard = memo<AgentAccountPoolCardProps>(() => null);

AgentAccountPoolCard.displayName = 'AgentAccountPoolCard';

export default AgentAccountPoolCard;
