import type { HarnessDefinitionEntry } from '../adapters/definitions';
import { HARNESS_DEFINITIONS } from '../adapters/definitions';
import type { HarnessServerDefault } from '../adapters/types';

export type ServerDefaultHeterogeneousIngress = HarnessServerDefault['ingress'];

export type ServerDefaultHeterogeneousTokenHeader = HarnessServerDefault['tokenHeader'];

type ServerDefaultHeterogeneousAgentConfig = HarnessServerDefault;

type ServerDefaultDefinition = Extract<HarnessDefinitionEntry, { serverDefault: object }>;

export type ServerDefaultHeterogeneousAgentType = ServerDefaultDefinition['type'];

const isServerDefaultDefinition = (
  definition: HarnessDefinitionEntry,
): definition is ServerDefaultDefinition => 'serverDefault' in definition;

export const SERVER_DEFAULT_HETEROGENEOUS_AGENT_CONFIG = Object.fromEntries(
  HARNESS_DEFINITIONS.filter(isServerDefaultDefinition).map(({ serverDefault, type }) => [
    type,
    serverDefault,
  ]),
) as {
  // Keyed per definition so each entry keeps its literal `ingress` / `tokenHeader`.
  [D in ServerDefaultDefinition as D['type']]: D['serverDefault'];
};

export const SERVER_DEFAULT_HETEROGENEOUS_AGENT_TYPES = HARNESS_DEFINITIONS.filter(
  isServerDefaultDefinition,
).map(({ type }) => type) as ServerDefaultHeterogeneousAgentType[];

export const getServerDefaultHeterogeneousAgentConfig = (
  agentType: string | undefined,
): ServerDefaultHeterogeneousAgentConfig | undefined => {
  if (!agentType || !Object.hasOwn(SERVER_DEFAULT_HETEROGENEOUS_AGENT_CONFIG, agentType)) return;
  return SERVER_DEFAULT_HETEROGENEOUS_AGENT_CONFIG[
    agentType as ServerDefaultHeterogeneousAgentType
  ];
};

export const isServerDefaultHeterogeneousAgentType = (
  agentType: string | undefined,
): agentType is ServerDefaultHeterogeneousAgentType =>
  !!getServerDefaultHeterogeneousAgentConfig(agentType);
