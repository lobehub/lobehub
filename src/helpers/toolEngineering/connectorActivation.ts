import { getUserDisabledToolIds } from '@lobechat/builtin-tools';
import { CLI_CONNECTORS, isOptInCustomPlugin, isOptInMcpConnector } from '@lobechat/const';
import {
  applyConnectorActivation,
  type ConnectorActivation,
  hasConnectorActivator,
  resolveConnectorActivation,
} from '@lobechat/mecha';
import {
  type AgentPluginEntry,
  getActivePluginIds,
  getOptedInPluginIds,
  resolveToolMode,
} from '@lobechat/types';

import { getAgentStoreState } from '@/store/agent';
import { getToolStoreState } from '@/store/tool';
import type { ToolStoreState } from '@/store/tool/initialState';
import { agentSkillsSelectors } from '@/store/tool/slices/agentSkills/selectors';
import { ComposioServerStatus } from '@/store/tool/slices/composioStore/types';
import { connectorSelectors } from '@/store/tool/slices/connector/selectors';
import { lobehubSkillStoreSelectors } from '@/store/tool/slices/lobehubSkillStore/selectors';
import type { LobeAgentChatConfig } from '@/types/agent';

/**
 * Every identifier the browser knows as a connector: MCP connectors, Composio
 * and LobeHub connections, installed plugins. A builtin tool or a skill that
 * shares a row with one of those sources is not a connector — it keeps its own
 * three-state policy.
 *
 * A CLI connector (Feishu) brings no tools of its own: its personal row is not
 * in a workspace's list, so its switch is read from the agent's plugins alone
 * (`useActivationSets`) and is left out here in every scope.
 */
export const getConnectorIdentifiers = (s: ToolStoreState = getToolStoreState()): string[] => {
  const notConnectors = new Set([
    ...CLI_CONNECTORS.map((connector) => connector.identifier),
    ...(s.builtinTools || []).map((tool) => tool.identifier),
    ...(s.builtinSkills || []).map((skill) => skill.identifier),
    ...agentSkillsSelectors.getAgentSkills(s).map((skill) => skill.identifier),
  ]);

  return [
    ...new Set([
      ...(s.connectors ?? []).map((connector) => connector.identifier),
      ...Object.values(s.agentConnectors ?? {}).flatMap((connectors) =>
        connectors.map((connector) => connector.identifier),
      ),
      ...(s.installedPlugins || []).map((plugin) => plugin.identifier),
      ...(s.composioServers || []).map((server) => server.identifier),
      ...(s.lobehubSkillServers || []).map((server) => server.identifier),
    ]),
  ].filter((identifier) => !notConnectors.has(identifier));
};

/**
 * The connectors `agentId` has to turn on before it can use them: the library's
 * user-defined MCPs, as connector rows or as legacy custom plugins. Every other
 * connector is on by default in agent mode, including one the agent owns: its
 * runs use that row instead of the library's.
 */
export const getOptInConnectorIds = (
  s: ToolStoreState = getToolStoreState(),
  agentId?: string,
  agentCreatedAt?: Date | string | null,
): string[] => {
  const agentRows = (agentId && s.agentConnectors?.[agentId]) || [];
  const owned = new Set(
    agentRows.filter((row) => row.agentId === agentId).map((row) => row.identifier),
  );

  return [
    ...new Set([
      ...[...(s.connectors ?? []), ...agentRows]
        .filter((connector) => isOptInMcpConnector(connector, agentCreatedAt))
        .map((connector) => connector.identifier),
      ...(s.installedPlugins ?? [])
        .filter((plugin) => isOptInCustomPlugin(plugin, agentCreatedAt))
        .map((plugin) => plugin.identifier),
    ]),
  ].filter((identifier) => !owned.has(identifier));
};

/** Connected tools visible to this agent in the current account or workspace. */
export const getConnectedConnectorIds = (
  s: ToolStoreState,
  agentId: string,
  connectorIds = getConnectorIdentifiers(s),
): string[] => {
  const connected = new Set([
    ...connectorSelectors.connectedMcpConnectorsForAgent(s, agentId).map((c) => c.identifier),
    ...(s.installedPlugins ?? []).filter((p) => !p.customParams?.composio).map((p) => p.identifier),
    ...(s.composioServers ?? [])
      .filter(
        (c) => c.status === ComposioServerStatus.ACTIVE && (!c.agentId || c.agentId === agentId),
      )
      .map((c) => c.identifier),
    ...lobehubSkillStoreSelectors.getConnectedServers(s).map((c) => c.identifier),
  ]);
  return connectorIds.filter((id) => connected.has(id));
};

export interface AgentConnectorActivation {
  activation: ConnectorActivation;
  connectorIds: string[];
  /** Connectors the agent has off: they leave every pool the run reads. */
  offIds: string[];
}

/**
 * The connector rule (`resolveConnectorActivation`) over the browser's stores:
 * uses the executing agent's mode and explicit overrides.
 */
export const resolveAgentConnectorActivation = (
  agent: {
    id?: string;
    chatConfig?: Pick<LobeAgentChatConfig, 'enableAgentMode' | 'toolMode'>;
    createdAt?: Date | string | null;
    enabledPluginIds?: readonly string[];
    /** The raw `plugins` field, before it is collapsed to pinned identifiers. */
    plugins?: AgentPluginEntry[];
  },
  /** Identifiers this turn brings in by itself (an @-mention, a runtime addition). */
  turnIds: readonly string[] = [],
  toolState: ToolStoreState = getToolStoreState(),
): AgentConnectorActivation => {
  const disabledIds = getUserDisabledToolIds(agent.plugins, agent.chatConfig);
  const connectorIds = getConnectorIdentifiers(toolState);
  const available = new Set(getConnectedConnectorIds(toolState, agent.id ?? '', connectorIds));
  const unavailable = connectorIds.filter((id) => !available.has(id));
  const optedInIds = getOptedInPluginIds(agent.plugins);
  const agentCreatedAt =
    agent.createdAt ??
    (agent.id ? getAgentStoreState().agentMap?.[agent.id]?.createdAt : undefined);
  // A user-defined MCP the agent has not turned on is off, whatever the mode.
  const notOptedIn = getOptInConnectorIds(toolState, agent.id, agentCreatedAt).filter(
    (id) => !optedInIds.includes(id),
  );
  const activation = resolveConnectorActivation({
    disabledIds: [...disabledIds, ...unavailable, ...notOptedIn],
    discoverByDefault: resolveToolMode(agent.chatConfig) === 'agent',
    hasActivator: hasConnectorActivator(
      agent.chatConfig,
      [...(agent.enabledPluginIds ?? getActivePluginIds(agent.plugins)), ...turnIds],
      disabledIds,
    ),
    optedInIds,
    turnIds: turnIds.filter((id) => !unavailable.includes(id)),
  });

  return {
    activation,
    connectorIds,
    offIds: connectorIds.filter((identifier) => !activation.isAllowed(identifier)),
  };
};

/**
 * The invocation candidates once the connector rule is applied: a connector
 * that is on leaves them (the activator finds it) unless the turn brings it in
 * or the run has no activator. Builtin tools and skills are left as listed.
 */
export const applyAgentConnectorActivation = (
  candidateIds: readonly string[],
  connectors: AgentConnectorActivation,
): string[] =>
  applyConnectorActivation(candidateIds, connectors.connectorIds, connectors.activation);
