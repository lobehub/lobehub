'use client';

import { ToolResult, ToolResultStatus } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { InstallPluginParams, InstallPluginState } from '../../../types';

export const InstallPluginRender = memo<
  BuiltinRenderProps<InstallPluginParams, InstallPluginState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');

  if (!pluginState) return null;

  return (
    <ToolResult>
      <ToolResultStatus
        tone={pluginState.installed ? 'success' : 'error'}
        title={
          pluginState.installed
            ? t('builtins.lobe-agent-management.render.installPlugin.success')
            : t('builtins.lobe-agent-management.render.installPlugin.failed')
        }
      />
    </ToolResult>
  );
});

InstallPluginRender.displayName = 'InstallPluginRender';

export default InstallPluginRender;
