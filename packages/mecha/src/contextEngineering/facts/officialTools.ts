import { AgentManagementManifest } from '@lobechat/builtin-tool-agent-management';
import { builtinTools } from '@lobechat/builtin-tools';
import { type ConnectorCatalogItem, getConnectorCatalog } from '@lobechat/const';
import type { AvailablePluginInfo, OfficialToolItem } from '@lobechat/context-engine';
import type { LobeBuiltinTool } from '@lobechat/types';

import type { ContextFactRequest } from './types';

const connectorIdentifier = (item: ConnectorCatalogItem) =>
  item.type === 'lobehub' ? item.provider.id : item.serverType.identifier;

/**
 * Discoverable builtin tools that should still be withheld from
 * `<available_plugins>`.
 *
 * `lobe-agent-management` stays discoverable so an ordinary agent can activate
 * it on demand when the user asks to create, update, or delegate to agents, but
 * it is not a routine capability to recommend attaching to newly created agents.
 */
const EXCLUDED_FROM_AVAILABLE_PLUGINS = new Set<string>([AgentManagementManifest.identifier]);

/**
 * The official tool catalog as the agent / group builder prompt lists it:
 * every visible builtin (connectors rendered through their canonical owner)
 * with whether the user still has it installed, then every connector this
 * deployment offers with its connection status.
 */
export const listOfficialTools = (params: {
  connectedConnectorIds: Set<string>;
  enabledPlugins: string[];
  features: ContextFactRequest['features'];
  /** Builtins the user removed; listed but not installed, so the builder does not pin them. */
  uninstalledBuiltinIds?: Set<string>;
}): OfficialToolItem[] => {
  const { connectedConnectorIds, enabledPlugins, features, uninstalledBuiltinIds } = params;
  const catalog = getConnectorCatalog({
    composio: features.composio,
    lobehub: features.lobehubSkill,
  });
  const connectorIdentifiers = new Set(catalog.map(connectorIdentifier));
  const officialTools: OfficialToolItem[] = [];

  for (const tool of builtinTools) {
    if (tool.hidden) continue;
    if (connectorIdentifiers.has(tool.identifier)) continue;
    officialTools.push({
      description: tool.manifest?.meta?.description,
      enabled: enabledPlugins.includes(tool.identifier),
      identifier: tool.identifier,
      installed: !uninstalledBuiltinIds?.has(tool.identifier),
      name: tool.manifest?.meta?.title || tool.identifier,
      type: 'builtin',
    });
  }

  for (const item of catalog) {
    if (item.type === 'composio') {
      officialTools.push({
        description: `LobeHub Mcp Server: ${item.serverType.label}`,
        enabled: enabledPlugins.includes(item.serverType.identifier),
        identifier: item.serverType.identifier,
        installed: connectedConnectorIds.has(item.serverType.identifier),
        name: item.serverType.label,
        type: 'composio',
      });
      continue;
    }
    officialTools.push({
      description: `LobeHub Skill Provider: ${item.provider.label}`,
      enabled: enabledPlugins.includes(item.provider.id),
      identifier: item.provider.id,
      installed: connectedConnectorIds.has(item.provider.id),
      name: item.provider.label,
      type: 'lobehub-skill',
    });
  }

  return officialTools;
};

/**
 * Plugins the agent-management tool may attach to a new agent: every
 * discoverable builtin (hidden builtins included — web browsing and the sandbox
 * are real capabilities; `discoverable: false` marks internal/system-role tools
 * across the repo), minus explicit exclusions and tools gated off for the user,
 * plus the connector catalog.
 */
export const listAvailablePlugins = (
  features: ContextFactRequest['features'],
  gatedToolIds?: Set<string>,
  tools: readonly Pick<
    LobeBuiltinTool,
    'discoverable' | 'identifier' | 'manifest'
  >[] = builtinTools,
): AvailablePluginInfo[] => {
  const catalog = getConnectorCatalog({
    composio: features.composio,
    lobehub: features.lobehubSkill,
  });
  const connectorIdentifiers = new Set(catalog.map(connectorIdentifier));
  const plugins: AvailablePluginInfo[] = [];

  for (const tool of tools) {
    if (tool.discoverable === false) continue;
    if (
      connectorIdentifiers.has(tool.identifier) ||
      EXCLUDED_FROM_AVAILABLE_PLUGINS.has(tool.identifier)
    )
      continue;
    if (gatedToolIds?.has(tool.identifier)) continue;
    plugins.push({
      description: tool.manifest?.meta?.description,
      identifier: tool.identifier,
      name: tool.manifest?.meta?.title || tool.identifier,
      type: 'builtin',
    });
  }

  for (const item of catalog) {
    if (item.type === 'composio') {
      plugins.push({
        description: item.serverType.description,
        identifier: item.serverType.identifier,
        name: item.serverType.label,
        type: 'composio',
      });
      continue;
    }
    plugins.push({
      description: item.provider.description,
      identifier: item.provider.id,
      name: item.provider.label,
      type: 'lobehub-skill',
    });
  }

  return plugins;
};
