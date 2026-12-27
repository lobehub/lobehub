'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import { memo } from 'react';

/**
 * The plan Claude Code asks to approve, as it stays in the conversation. Shown in
 * full: it reads as part of the reply, so the conversation is its only scroll.
 */
const PlanView = memo<{ plan: string }>(({ plan }) => (
  <ToolResult>
    <ToolResultText maxHeight={false}>{plan}</ToolResultText>
  </ToolResult>
));

PlanView.displayName = 'ClaudeCodePlanView';

export default PlanView;
