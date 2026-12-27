'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { SkillArgs } from '../../../types';

/** The skill's instructions. Its name is in the title row. */
const Skill = memo<BuiltinRenderProps<SkillArgs>>(({ content }) => {
  if (!content) return null;

  return (
    <ToolResult>
      <ToolResultText>{content}</ToolResultText>
    </ToolResult>
  );
});

Skill.displayName = 'ClaudeCodeSkill';

export default Skill;
