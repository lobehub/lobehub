'use client';

import { ToolResult, ToolResultEmpty, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import { type BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { ActivateSkillParams, ActivateSkillState } from '../../../types';

/** What the skill is for, then the instructions the model just read. */
const ActivateSkill = memo<BuiltinRenderProps<ActivateSkillParams, ActivateSkillState>>(
  ({ content, pluginState }) => {
    const description = pluginState?.description;
    if (!description && !content) return null;

    return (
      <ToolResult>
        {description && <ToolResultEmpty>{description}</ToolResultEmpty>}
        {typeof content === 'string' && content && <ToolResultText>{content}</ToolResultText>}
      </ToolResult>
    );
  },
);

ActivateSkill.displayName = 'ActivateSkill';

export default ActivateSkill;
