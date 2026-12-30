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

import type { InstallPluginParams, InstallPluginState } from '../../types';

/** The tool by icon and name. Only what stands in the way of using it gets a line. */
const InstallPlugin = memo<BuiltinRenderProps<InstallPluginParams, InstallPluginState>>(
  ({ pluginState }) => {
    const { t } = useTranslation('plugin');
    if (!pluginState?.pluginId) return null;

    const { awaitingApproval, error, isComposio, isLobehubSkill, pluginId } = pluginState;
    // Installed is the tick in the title row, which names the tool.
    if (!error && !awaitingApproval) return null;

    return (
      <ToolResult>
        <ToolResultSection>
          <ToolTag identifier={pluginId} variant={'compact'} />
        </ToolResultSection>
        {error ? (
          <ToolResultStatus
            title={t('builtins.lobe-agent-management.render.installPlugin.failed')}
            tone={'error'}
          >
            {error}
          </ToolResultStatus>
        ) : (
          awaitingApproval && (
            <ToolResultStatus
              tone={'waiting'}
              title={t(
                isComposio || isLobehubSkill
                  ? 'builtins.builtin-agent-builder.render.installPlugin.waitingAuth'
                  : 'builtins.builtin-agent-builder.render.installPlugin.waitingApproval',
              )}
            />
          )
        )}
      </ToolResult>
    );
  },
);

InstallPlugin.displayName = 'InstallPlugin';

export default InstallPlugin;
