import { memo } from 'react';

export interface HeteroEngineCodingPlanFooterProps {
  agentId: string;
  canEdit: boolean;
  providerType?: string;
}

/**
 * Cloud slot rendered below non-coding-plan engine settings (e.g. LobeHub Harness) to remind
 * users that their account-level coding plan remains active. Nothing in OSS.
 */
const HeteroEngineCodingPlanFooter = memo<HeteroEngineCodingPlanFooterProps>(() => null);

HeteroEngineCodingPlanFooter.displayName = 'HeteroEngineCodingPlanFooter';

export default HeteroEngineCodingPlanFooter;
