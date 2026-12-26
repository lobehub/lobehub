'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { cx } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Check, X } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { highlightTextStyles, inspectorTextStyles, shinyTextStyles } from '@/styles';

import type { InstallPluginParams, InstallPluginState } from '../../../types';

const styles = stylex.create({ statusIcon: { marginBlockEnd: '-2px', marginInlineStart: '4px' } });

export const InstallPluginInspector = memo<
  BuiltinInspectorProps<InstallPluginParams, InstallPluginState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const identifier = args?.identifier || partialArgs?.identifier;
  const displayName = pluginState?.pluginName || identifier;

  // Initial streaming state
  if (isArgumentsStreaming && !identifier) {
    return (
      <div className={inspectorTextStyles.root}>
        <span className={shinyTextStyles.shinyText}>
          {t('builtins.builtin-agent-builder.apiName.installPlugin')}
        </span>
      </div>
    );
  }

  // Get installation result
  const isSuccess = pluginState?.success && pluginState?.installed;
  const hasResult = pluginState?.success !== undefined;

  return (
    <div className={inspectorTextStyles.root}>
      <span className={cx((isArgumentsStreaming || isLoading) && shinyTextStyles.shinyText)}>
        {t('builtins.builtin-agent-builder.apiName.installPlugin')}:{' '}
      </span>
      {displayName && <span className={highlightTextStyles.primary}>{displayName}</span>}
      {!isLoading &&
        hasResult &&
        (isSuccess ? (
          <Check
            className={stylex.props(styles.statusIcon).className}
            color={cssVar.colorSuccess}
            size="1em"
          />
        ) : (
          <X
            className={stylex.props(styles.statusIcon).className}
            color={cssVar.colorError}
            size="1em"
          />
        ))}
    </div>
  );
});

InstallPluginInspector.displayName = 'InstallPluginInspector';

export default InstallPluginInspector;
