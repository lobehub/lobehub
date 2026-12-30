'use client';

import {
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Avatar, Button, Tag } from '@lobehub/ui';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useMarketAuth } from '@/layout/AuthProvider/MarketAuth';
import { useAgentStore } from '@/store/agent';
import { useToolStore } from '@/store/tool';
import { mcpStoreSelectors, pluginSelectors } from '@/store/tool/selectors';

import type { MarketToolItem, SearchMarketToolsParams, SearchMarketToolsState } from '../../types';

interface ToolItemProps {
  tool: MarketToolItem;
}

const ToolItem = memo<ToolItemProps>(({ tool }) => {
  const { t } = useTranslation('plugin');
  const { isAuthenticated, signIn } = useMarketAuth();
  const [localInstalling, setLocalInstalling] = useState(false);

  const [installed, installing, installMCPPlugin, cancelInstallMCPPlugin] = useToolStore((s) => [
    pluginSelectors.isPluginInstalled(tool.identifier)(s),
    mcpStoreSelectors.isMCPInstalling(tool.identifier)(s),
    s.installMCPPlugin,
    s.cancelInstallMCPPlugin,
  ]);

  const togglePlugin = useAgentStore((s) => s.togglePlugin);

  const isCloudMcp = !!(tool.cloudEndPoint || tool.haveCloudEndpoint);
  const isInstalling = installing || localInstalling;

  const handleInstall = async () => {
    // If this is a cloud MCP and user is not authenticated, request authorization first
    if (isCloudMcp && !isAuthenticated) {
      try {
        await signIn();
      } catch {
        return;
      }
    }

    setLocalInstalling(true);
    try {
      const isSuccess = await installMCPPlugin(tool.identifier);
      if (isSuccess) {
        await togglePlugin(tool.identifier, true);
      }
    } finally {
      setLocalInstalling(false);
    }
  };

  const handleCancel = async () => {
    await cancelInstallMCPPlugin(tool.identifier);
  };

  return (
    <ToolResultRow
      description={tool.description}
      icon={<Avatar avatar={tool.icon || '🔧'} shape={'square'} size={32} />}
      tags={tool.author && <Tag>{tool.author}</Tag>}
      title={tool.name}
      actions={
        installed || tool.installed ? undefined : isInstalling ? (
          <Button size={'small'} variant={'secondary'} onClick={handleCancel}>
            {t('builtins.builtin-agent-builder.render.searchTools.cancel')}
          </Button>
        ) : (
          <Button size={'small'} onClick={handleInstall}>
            {t('builtins.builtin-agent-builder.render.searchTools.install')}
          </Button>
        )
      }
      meta={
        (installed || tool.installed) &&
        t('builtins.builtin-agent-builder.render.searchTools.installed')
      }
    />
  );
});

ToolItem.displayName = 'ToolItem';

const SearchMarketTools = memo<BuiltinRenderProps<SearchMarketToolsParams, SearchMarketToolsState>>(
  ({ pluginState }) => {
    const { t } = useTranslation('plugin');
    const tools = pluginState?.tools ?? [];

    return (
      <ToolResult>
        {tools.length === 0 ? (
          <ToolResultEmpty>
            {t('builtins.builtin-agent-builder.inspector.noResults')}
          </ToolResultEmpty>
        ) : (
          <ToolResultList>
            {tools.map((tool) => (
              <ToolItem key={tool.identifier} tool={tool} />
            ))}
          </ToolResultList>
        )}
      </ToolResult>
    );
  },
);

SearchMarketTools.displayName = 'SearchMarketTools';

export default SearchMarketTools;
