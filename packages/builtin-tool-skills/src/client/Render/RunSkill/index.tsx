'use client';

import {
  ToolResult,
  ToolResultSection,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import { type BuiltinRenderProps } from '@lobechat/types';
import { Text } from '@lobehub/ui';
import { memo } from 'react';

import type { ActivateSkillParams, ActivateSkillState } from '../../../types';

const RunSkill = memo<BuiltinRenderProps<ActivateSkillParams, ActivateSkillState>>(
  ({ content, pluginState }) => {
    const description = pluginState?.description;

    if (!description && !content) return null;

    return (
      <ToolResult>
        {description && (
          <ToolResultSection>
            <Text type={'secondary'}>{description}</Text>
          </ToolResultSection>
        )}
        {content && <ToolResultText>{content}</ToolResultText>}
      </ToolResult>
    );
  },
);

export default RunSkill;
