import { connectorToolIdentifier, getDisabledPluginIds } from '@lobechat/types';
import { useEffect, useState } from 'react';

import { getRunConnectors, refreshRunConnectors } from '@/services/runConnectors';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { refreshMcpAppDiscovery } from '@/store/mcpApp/discovery';
import { useMcpAppStore } from '@/store/mcpApp/store';
import { getToolStoreState, useToolStore } from '@/store/tool';
import { pluginSelectors } from '@/store/tool/selectors';
import { connectorSelectors } from '@/store/tool/slices/connector/selectors';

import { selectMcpAppEntrypoints } from './entrypoints';

/** Refresh legacy cached discovery once per user session, without schema migration. */
export const useMcpAppEntrypoints = (agentId?: string, topicId?: string) => {
  // The conversation's connector rows as the server lists them, personal ones
  // included; until listed (or outside a workspace) the local lists stand in
  const [runRows, setRunRows] = useState(() => getRunConnectors({ agentId, topicId }));
  useEffect(() => {
    setRunRows(getRunConnectors({ agentId, topicId }));
    if (!agentId) return;
    let live = true;
    void refreshRunConnectors({ agentId, topicId }).then((rows) => {
      if (live && rows) setRunRows(rows);
    });
    return () => {
      live = false;
    };
  }, [agentId, topicId]);
  const agentPlugins = useAgentStore((s) =>
    agentId ? agentSelectors.getAgentConfigById(agentId)(s)?.plugins : undefined,
  );
  const [plugins, pluginsConfirmed, connectors, agentConnectors] = useToolStore((s) => [
    s.installedPlugins,
    pluginSelectors.isInstalledPluginsServerConfirmed(s),
    s.connectors,
    s.agentConnectors,
  ]);
  const discoveredPluginManifests = useMcpAppStore((s) => s.discoveredPluginManifests);
  useEffect(() => {
    const state = getToolStoreState();
    if (!pluginSelectors.isInstalledPluginsServerConfirmed(state))
      void state.refreshPlugins().catch(() => {});
    void getToolStoreState()
      .ensureConfirmedConnectors(agentId)
      .catch(() => {});
  }, [agentId]);
  useEffect(() => {
    const state = getToolStoreState();
    for (const row of [...connectors, ...(agentId ? (agentConnectors[agentId] ?? []) : [])]) {
      const connector = connectorSelectors.connectorByIdentifierForAgent(
        row.agentId
          ? row.identifier
          : connectorToolIdentifier(row, undefined, new Set(connectors.map((c) => c.identifier))),
        agentId,
      )(state);
      if (connector?.id !== row.id || !connector.isEnabled) continue;
      if (!(connector.mcpServerUrl || connector.mcpConnectionType === 'stdio')) continue;
      if (
        connector.tools.some((tool) => !Array.isArray(tool.metadata?.entrypoints)) ||
        !connector.tools.length
      )
        refreshMcpAppDiscovery(`connector:${connector.id}`, () =>
          state.syncConnectorTools(connector.id),
        );
    }
    // A plugin painted from the local cache lacks its URL or command: its one
    // discovery attempt waits for the server's records
    for (const plugin of pluginsConfirmed ? plugins : []) {
      const config = plugin.customParams?.mcp;
      if (!config || plugin.manifest?.mcpAppEntrypoints !== undefined) continue;
      refreshMcpAppDiscovery(`plugin:${plugin.identifier}`, async (isCurrent) => {
        const { mcpService } = await import('@/services/mcp');
        // Same params as the plugin's tool calls: its settings carry credentials
        const manifest = await mcpService.getPluginMcpManifest(plugin);
        if (!manifest || !isCurrent()) return;
        useMcpAppStore.setState(
          (s) => ({
            discoveredPluginManifests: {
              ...s.discoveredPluginManifests,
              [plugin.identifier]: manifest,
            },
          }),
          false,
          'mcpApp/pluginManifestDiscovered',
        );
      });
    }
  }, [plugins, pluginsConfirmed, connectors, agentConnectors, agentId]);
  return selectMcpAppEntrypoints(
    getToolStoreState(),
    agentId,
    runRows,
    discoveredPluginManifests,
  ).filter(
    // The agent disables a connector, not one row's tool prefix
    (entry) =>
      !getDisabledPluginIds(agentPlugins).includes(entry.connectorIdentifier ?? entry.identifier),
  );
};
