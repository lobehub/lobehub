import { builtinTools, runtimeManagedToolIds } from '@lobechat/builtin-tools';
import { type ConnectorCatalogItem, getConnectorCatalog } from '@lobechat/const';
import type { AvailablePluginInfo, OfficialToolItem } from '@lobechat/context-engine';

import { isDeviceToolIdentifier } from '../../toolSet/deviceTools';
import type { ContextFactRequest } from './types';

/**
 * Device tools whose enablement the run's device plan owns (local-system,
 * remote-device, browser). Pinning one on an agent changes nothing. Computer
 * Use is a device tool too, but pinning it is the user's opt-in, so it stays
 * attachable.
 */
const RUNTIME_OWNED_DEVICE_TOOL_IDS = new Set(
  runtimeManagedToolIds.filter((identifier) => isDeviceToolIdentifier(identifier)),
);

const connectorIdentifier = (item: ConnectorCatalogItem) =>
  item.type === 'lobehub' ? item.provider.id : item.serverType.identifier;

/**
 * Tools that only make sense for the agent they ship with; never offered as
 * something to create a new agent with.
 */
const INTERNAL_TOOLS = new Set([
  'lobe-agent-management',
  'builtin-agent-builder',
  'builtin-group-agent-builder',
  'builtin-page-agent',
]);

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
 * Plugins the agent-management tool may attach to a new agent: every builtin
 * except the internal ones (hidden builtins included — web browsing and the
 * sandbox are real capabilities) and those gated off for the user, plus the
 * connector catalog.
 *
 * Runtime-owned device tools (local-system, remote-device, browser) are left
 * out. The run's device plan turns them on or off, so pinning one on an agent
 * does nothing. Listing them also made the model treat this catalog as the
 * list of tools it could activate: it called `activateTools(["lobe-remote-device"])`
 * on a run without a device and got "Not found" for a tool it had just been
 * shown.
 */
export const listAvailablePlugins = (
  features: ContextFactRequest['features'],
  gatedToolIds?: Set<string>,
): AvailablePluginInfo[] => {
  const catalog = getConnectorCatalog({
    composio: features.composio,
    lobehub: features.lobehubSkill,
  });
  const connectorIdentifiers = new Set(catalog.map(connectorIdentifier));
  const plugins: AvailablePluginInfo[] = [];

  for (const tool of builtinTools) {
    if (
      connectorIdentifiers.has(tool.identifier) ||
      INTERNAL_TOOLS.has(tool.identifier) ||
      RUNTIME_OWNED_DEVICE_TOOL_IDS.has(tool.identifier)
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
