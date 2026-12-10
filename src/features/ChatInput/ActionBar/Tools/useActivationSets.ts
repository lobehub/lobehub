import { getLegacyDisabledBuiltinToolIds, onDemandBuiltinToolIds } from '@lobechat/builtin-tools';
import { CLI_CONNECTORS } from '@lobechat/const';
import { type AgentPluginEntry, getBuiltinOverrides } from '@lobechat/types';
import isEqual from 'fast-deep-equal';
import { useMemo } from 'react';

import {
  getConnectedConnectorIds,
  getConnectorIdentifiers,
  getOptInConnectorIds,
} from '@/helpers/toolEngineering/connectorActivation';
import { useAgentStore } from '@/store/agent';
import { useToolStore } from '@/store/tool';

import { resolveDisabledIds } from './librarySkillPolicy';

/**
 * The identifier sets the Tools popover groups its rows by.
 *
 * Connected tools and configurable builtins default to on-demand (`auto`) in
 * Agent mode and require an explicit entry in Chat / Custom modes. A
 * user-defined MCP (`optInConnectorIds`) requires one in every mode. A legacy
 * `pinned` entry reads as on, so rows are strictly two-state (on-demand vs disabled).
 */
export const resolveActivationSets = ({
  connectedConnectorIds,
  connectorIds: connectorIdList,
  discoverBuiltins = true,
  optInConnectorIds = [],
  uninstalled = [],
  rawPlugins,
}: {
  connectedConnectorIds: readonly string[];
  connectorIds: readonly string[];
  discoverBuiltins?: boolean;
  /** User-defined MCPs: off for the agent until it turns them on. */
  optInConnectorIds?: readonly string[];
  /** The agent's raw `plugins` field, disabled and `auto` entries included. */
  rawPlugins: AgentPluginEntry[] | undefined;
  uninstalled?: readonly string[];
}) => {
  const connectorIds = new Set(connectorIdList);
  const cliConnectorIds = CLI_CONNECTORS.map((connector) => connector.identifier);
  const connected = new Set(connectedConnectorIds);
  const optInIds = new Set(discoverBuiltins ? optInConnectorIds : connectorIdList);

  return {
    connectedConnectorIds: connected,
    connectorIds,
    disabledIdSet: new Set([
      ...getLegacyDisabledBuiltinToolIds(uninstalled, getBuiltinOverrides(rawPlugins)),
      ...connectorIdList.filter((id) => !connected.has(id)),
      ...resolveDisabledIds(
        rawPlugins,
        // A CLI connector (Feishu) is a connector like GitHub: on by default in
        // Agent mode, off without an entry in Chat / Custom modes (`getConnectorMode`).
        discoverBuiltins ? optInIds : [...optInIds, ...onDemandBuiltinToolIds, ...cliConnectorIds],
      ),
    ]),
    /** Identifiers that are off without an entry, so Auto must be written explicitly. */
    optInIds,
  };
};

/** {@link resolveActivationSets} over the tool store. */
export const useActivationSets = (
  agentId: string,
  rawPlugins: AgentPluginEntry[] | undefined,
  discoverBuiltins: boolean,
) => {
  const agentCreatedAt = useAgentStore((s) =>
    agentId ? s.agentMap?.[agentId]?.createdAt : undefined,
  );
  const { connectorIds, connectedConnectorIds, optInConnectorIds } = useToolStore((state) => {
    const connectorIds = getConnectorIdentifiers(state);
    return {
      connectorIds,
      connectedConnectorIds: getConnectedConnectorIds(state, agentId, connectorIds),
      optInConnectorIds: getOptInConnectorIds(state, agentId, agentCreatedAt).filter((id) =>
        connectorIds.includes(id),
      ),
    };
  }, isEqual);
  const uninstalled = useToolStore((s) => s.uninstalledBuiltinTools);

  return useMemo(
    () =>
      resolveActivationSets({
        connectedConnectorIds,
        connectorIds,
        discoverBuiltins,
        optInConnectorIds,
        rawPlugins,
        uninstalled,
      }),
    [
      connectedConnectorIds,
      connectorIds,
      discoverBuiltins,
      optInConnectorIds,
      rawPlugins,
      uninstalled,
    ],
  );
};
