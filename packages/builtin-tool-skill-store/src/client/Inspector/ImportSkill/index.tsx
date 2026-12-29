'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ImportSkillParams, ImportSkillState } from '../../../types';

export const ImportSkillInspector = memo<
  BuiltinInspectorProps<ImportSkillParams, ImportSkillState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState, result }) => {
  const { t } = useTranslation('plugin');

  const url = args?.url || partialArgs?.url;
  const displayName = pluginState?.name || url;

  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      error={!active && pluginState?.success === false && !result?.error}
      subject={displayName}
      title={t('builtins.builtin-skill-store.apiName.importSkill')}
    />
  );
});

ImportSkillInspector.displayName = 'ImportSkillInspector';
