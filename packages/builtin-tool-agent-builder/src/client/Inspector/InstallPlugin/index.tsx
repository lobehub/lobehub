'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { InstallPluginParams, InstallPluginState } from '../../../types';

export const InstallPluginInspector = memo<
  BuiltinInspectorProps<InstallPluginParams, InstallPluginState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState, result }) => {
  const { t } = useTranslation('plugin');

  const identifier = args?.identifier || partialArgs?.identifier;
  const displayName = pluginState?.pluginName || identifier;

  const active = isArgumentsStreaming || isLoading;

  return (
    <InspectorRow
      active={active}
      error={!active && pluginState?.success === false && !result?.error}
      subject={displayName}
      title={t('builtins.builtin-agent-builder.apiName.installPlugin')}
    />
  );
});

InstallPluginInspector.displayName = 'InstallPluginInspector';

export default InstallPluginInspector;
