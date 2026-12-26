'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { type BuiltinInspectorProps } from '@lobechat/types';
import { SkillsIcon } from '@lobehub/ui/icons';
import { type TFunction } from 'i18next';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ActivateSkillParams, ActivateSkillSource, ActivateSkillState } from '../../../types';

/**
 * `t` is invoked with literal keys per branch so i18next's typed-key map can
 * still validate the call site.
 */
const resolveLabel = (t: TFunction<'plugin'>, source: ActivateSkillSource | undefined): string => {
  switch (source) {
    case 'agent': {
      return t('builtins.builtin-skills.apiName.activateAgentSkill');
    }
    case 'device': {
      return t('builtins.builtin-skills.apiName.activateDeviceSkill');
    }
    case 'project': {
      return t('builtins.builtin-skills.apiName.activateProjectSkill');
    }
    default: {
      return t('builtins.builtin-skills.apiName.activateSkill');
    }
  }
};

export const ActivateSkillInspector = memo<
  BuiltinInspectorProps<ActivateSkillParams, ActivateSkillState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const name = args?.name || partialArgs?.name;
  const displayName = pluginState?.title || pluginState?.name || name;
  const label = resolveLabel(t, pluginState?.source);

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={displayName}
      subjectIcon={<SkillsIcon size="1em" />}
      title={label}
    />
  );
});

ActivateSkillInspector.displayName = 'ActivateSkillInspector';
