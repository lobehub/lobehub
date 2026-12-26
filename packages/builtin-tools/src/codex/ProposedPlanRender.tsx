'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import ProposedPlanDecision from './ProposedPlanDecision';

/** Plugin state of a `proposed_plan` tool message (see `codexPlanMode` in heterogeneous-agents). */
export interface CodexProposedPlanState {
  plan?: { completed?: boolean; text?: string };
}

/**
 * A plan Codex proposed in plan mode. `item/plan/delta` streams the text; the
 * completed plan item (the tool result) is the plan of record. The latest
 * plan offers to carry it out or keep discussing.
 */
const ProposedPlanRender = memo<BuiltinRenderProps<unknown, CodexProposedPlanState, string>>(
  ({ content, messageId, pluginState, toolCallId }) => {
    const completed = pluginState?.plan?.completed === true || !!content;
    const text = (completed && content) || pluginState?.plan?.text || '';
    if (!text) return null;

    return (
      <>
        <div data-testid={'codex-proposed-plan'}>
          <ToolResult>
            <ToolResultText animated={!completed} maxHeight={false}>
              {text}
            </ToolResultText>
          </ToolResult>
        </div>
        {completed && <ProposedPlanDecision messageId={messageId} toolCallId={toolCallId} />}
      </>
    );
  },
);

ProposedPlanRender.displayName = 'CodexProposedPlanRender';

export default ProposedPlanRender;
