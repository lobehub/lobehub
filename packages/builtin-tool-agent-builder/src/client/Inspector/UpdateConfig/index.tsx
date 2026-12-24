'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { cx } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Check } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { highlightTextStyles, inspectorTextStyles, shinyTextStyles } from '@/styles';

import type { UpdateAgentConfigParams, UpdateConfigState } from '../../../types';

const styles = stylex.create({ statusIcon: { marginBlockEnd: '-2px', marginInlineStart: '4px' } });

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

  // Initial streaming state
  if (isArgumentsStreaming && !displayText) {
    return (
      <div className={inspectorTextStyles.root}>
        <span className={shinyTextStyles.shinyText}>
          {t('builtins.builtin-agent-builder.apiName.updateConfig')}
        </span>
      </div>
    );
  }

  const isSuccess = pluginState?.success;

  return (
    <div className={inspectorTextStyles.root}>
      <span className={cx((isArgumentsStreaming || isLoading) && shinyTextStyles.shinyText)}>
        {t('builtins.builtin-agent-builder.apiName.updateConfig')}
      </span>
      {displayText && (
        <>
          :<span className={highlightTextStyles.primary}>{displayText}</span>
        </>
      )}
      {!isLoading && isSuccess && (
        <Check
          className={stylex.props(styles.statusIcon).className}
          color={cssVar.colorSuccess}
          size="1em"
        />
      )}
    </div>
  );
});

UpdateConfigInspector.displayName = 'UpdateConfigInspector';

export default UpdateConfigInspector;
