'use client';

import type { ClaudeCodePermissionInterventionArgs } from '@lobechat/heterogeneous-agents/claudeCodePermission/shared';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import PlanView from '../Render/PermissionRequest/PlanView';

/**
 * A plan waiting for approval, shown in the conversation while the input bar
 * asks for the decision. Other AskUserQuestion cards stay in the bar alone.
 */
const PlanApprovalStreaming = memo<
  BuiltinStreamingProps<Partial<ClaudeCodePermissionInterventionArgs> | undefined>
>(({ args }) => {
  const detail = args?.claudeCodePermission;
  if (detail?.kind !== 'exitPlan' || !detail.plan) return null;

  return <PlanView plan={detail.plan} />;
});

PlanApprovalStreaming.displayName = 'CCPlanApprovalStreaming';

export default PlanApprovalStreaming;
