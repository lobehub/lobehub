import { memo } from 'react';

import type { DriverTarget } from '@/features/AgentDriver/switchPlan';

export interface DriverSwitchExtraNoticeProps {
  agentId: string;
  currentType?: string;
  target: DriverTarget;
}

/**
 * Deployment-specific notice appended to the Agent Driver switch confirmation modal
 * (e.g. Cloud Coding Plan retention notice when leaving Claude Code). Nothing in OSS.
 */
const DriverSwitchExtraNotice = memo<DriverSwitchExtraNoticeProps>(() => null);

DriverSwitchExtraNotice.displayName = 'DriverSwitchExtraNotice';

export default DriverSwitchExtraNotice;
