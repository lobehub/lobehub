import { getOfficialMcpServerById } from '@lobechat/const';

import {
  MOBILE_SELECTION_PARAM,
  parseMobileSelection,
} from '@/features/Settings/skill/mobileSelection';
import type { ToolStoreState } from '@/store/tool/initialState';
import { pluginSelectors } from '@/store/tool/selectors';
import { connectorSelectors, type ConnectorWithTools } from '@/store/tool/slices/connector';

import { buildInstalledDetailPath } from './paths';

export interface CustomMcpNavItem {
  avatar?: string;
  identifier: string;
  key: string;
  path: string;
  private: boolean;
  title: string;
}

/**
 * Official remote MCP servers from the Apps catalog create `custom` connector
 * rows (`connectOfficialMcp`) and already appear under "Connected apps".
 */
const isOfficialAppMcp = (connector: ConnectorWithTools): boolean => {
  const official = getOfficialMcpServerById(connector.identifier);
  return Boolean(
    official && connector.mcpServerUrl === official.url && connector.visibility !== 'private',
  );
};

export const getCustomMcpItems = (state: ToolStoreState): CustomMcpNavItem[] => {
  const connectors = connectorSelectors
    .customConnectors(state)
    .filter((connector) => !isOfficialAppMcp(connector))
    .map((connector) => ({
      avatar:
        typeof connector.metadata?.avatar === 'string' ? connector.metadata.avatar : undefined,
      identifier: connector.identifier,
      key: `connector:${connector.id}`,
      path: buildInstalledDetailPath(
        'mcp',
        connector.identifier,
        'mcp-connector',
        connector.visibility,
      ),
      private: connector.visibility === 'private',
      title: connector.name || connector.identifier,
    }));

  const sharedCustomIds = new Set(
    connectors.filter((item) => !item.private).map((item) => item.identifier),
  );
  const legacy = pluginSelectors
    .installedPluginMetaList(state)
    .filter((plugin) => plugin.type === 'customPlugin' && !sharedCustomIds.has(plugin.identifier))
    .map((plugin) => ({
      avatar: plugin.avatar,
      identifier: plugin.identifier,
      key: `plugin:${plugin.identifier}`,
      path: buildInstalledDetailPath('mcp', plugin.identifier, 'mcp-connector'),
      private: false,
      title: plugin.title || plugin.identifier,
    }));

  return [...connectors, ...legacy];
};

export const isCustomMcpNavActive = (
  item: Pick<CustomMcpNavItem, 'identifier' | 'private'>,
  subPath: string | undefined,
  search: string,
): boolean => {
  if (subPath !== 'mcp/installed' && subPath !== 'connector/installed') return false;
  const params = new URLSearchParams(search);
  const selected = parseMobileSelection(params.get(MOBILE_SELECTION_PARAM));
  if (selected?.type !== 'mcp-connector' || selected.identifier !== item.identifier) return false;
  return item.private === (params.get('visibility') === 'private');
};
