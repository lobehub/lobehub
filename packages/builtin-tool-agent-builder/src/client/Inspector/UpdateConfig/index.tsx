'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdateAgentConfigParams, UpdateConfigState } from '../../../types';

export const UpdateConfigInspector = memo<
  BuiltinInspectorProps<UpdateAgentConfigParams, UpdateConfigState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const togglePlugin = args?.togglePlugin || partialArgs?.togglePlugin;
  const config = args?.config || partialArgs?.config;
  const meta = args?.meta || partialArgs?.meta;

  // Build display text
  const displayText = useMemo(() => {
    // If toggling plugin, show that info
    if (togglePlugin?.pluginId) {
      const enabled = togglePlugin.enabled ?? pluginState?.togglePlugin?.enabled;
      const action =
        enabled === true
          ? t('builtins.builtin-agent-builder.inspector.enablePlugin')
          : enabled === false
            ? t('builtins.builtin-agent-builder.inspector.disablePlugin')
            : t('builtins.builtin-agent-builder.inspector.togglePlugin');
      return `${action} ${togglePlugin.pluginId}`;
    }

    // Otherwise show updated fields
    const fields: string[] = [];
    if (config) {
      if (config.model) fields.push('model');
      if (config.provider) fields.push('provider');
      if (config.plugins) fields.push('plugins');
      if (config.params) fields.push('params');
      if (config.chatConfig) fields.push('chatConfig');
    }
    if (meta) {
      if (meta.title) fields.push('title');
      if (meta.description) fields.push('description');
      if (meta.avatar) fields.push('avatar');
    }

    return fields.length > 0 ? fields.join(', ') : '';
  }, [togglePlugin, config, meta, pluginState, t]);

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={displayText}
      title={t('builtins.builtin-agent-builder.apiName.updateConfig')}
    />
  );
});

UpdateConfigInspector.displayName = 'UpdateConfigInspector';

export default UpdateConfigInspector;
