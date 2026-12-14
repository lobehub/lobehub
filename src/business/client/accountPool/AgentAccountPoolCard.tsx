import { memo } from 'react';

export interface AgentAccountPoolCardProps {
  agentId: string;
  /** The agent's heterogeneous provider type, e.g. `claude-code`. */
  providerType: string;
}

/**
 * The 额度 (quota) section of the agent's environment settings, below the current device:
 * which subscription account pool it runs on and the accounts behind it. Not mounted for a
 * Coding Plan machine, which bills against its plan. Nothing in the open-source build, which
 * has no pools.
 */
const AgentAccountPoolCard = memo<AgentAccountPoolCardProps>(() => null);

AgentAccountPoolCard.displayName = 'AgentAccountPoolCard';

export default AgentAccountPoolCard;
