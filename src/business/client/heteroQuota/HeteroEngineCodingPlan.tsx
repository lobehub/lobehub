import { memo } from 'react';

export interface HeteroEngineCodingPlanProps {
  agentId: string;
  canEdit: boolean;
  /**
   * Where inside `EngineEditor` this slot renders:
   * - `auth-subscription`: nested directly under Auth Mode (Subscription) inside the engine card
   * - `engine-footer`: compact status strip below non-coding-plan engine settings (e.g. Harness)
   */
  placement?: 'auth-subscription' | 'engine-footer';
  providerType?: string;
}

const HeteroEngineCodingPlan = memo<HeteroEngineCodingPlanProps>(() => null);

HeteroEngineCodingPlan.displayName = 'HeteroEngineCodingPlan';

export default HeteroEngineCodingPlan;
