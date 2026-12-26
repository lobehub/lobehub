'use client';

import {
  ToolResult,
  ToolResultSection,
  ToolResultStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import ToolTag from '@/features/ToolTag';

import type { InstallPluginParams, InstallPluginState } from '../../../types';

export const InstallPluginRender = memo<
  BuiltinRenderProps<InstallPluginParams, InstallPluginState>
>(({ args, pluginState }) => {
  const { t } = useTranslation('plugin');

  if (!pluginState) return null;

  return (
    <ToolResult>
      {pluginState.installed ? (
        <ToolResultSection>
          <ToolTag identifier={pluginState.pluginId || args.identifier} variant={'compact'} />
        </ToolResultSection>
      ) : (
        <ToolResultStatus
          title={t('builtins.lobe-agent-management.render.installPlugin.failed')}
          tone={'error'}
        />
      )}
    </ToolResult>
  );
});

InstallPluginRender.displayName = 'InstallPluginRender';

export default InstallPluginRender;
