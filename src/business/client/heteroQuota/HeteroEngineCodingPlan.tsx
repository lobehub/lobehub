import { memo } from 'react';

export interface HeteroEngineCodingPlanProps {
  agentId: string;
  canEdit: boolean;
  providerType: string;
}

const HeteroEngineCodingPlan = memo<HeteroEngineCodingPlanProps>(() => null);

HeteroEngineCodingPlan.displayName = 'HeteroEngineCodingPlan';

export default HeteroEngineCodingPlan;
