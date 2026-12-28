'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ClaudeCodeApiName, type SkillArgs } from '../../types';

export const SkillInspector = memo<BuiltinInspectorProps<SkillArgs>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');
    const label = t(ClaudeCodeApiName.Skill as any);
    const skillName = args?.skill || partialArgs?.skill;

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={skillName}
        subjectIcon={<SkillsIcon size="1em" />}
        title={label}
      />
    );
  },
);

SkillInspector.displayName = 'ClaudeCodeSkillInspector';
