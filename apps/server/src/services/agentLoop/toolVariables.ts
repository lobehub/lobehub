import { AgentRuntime } from '@lobechat/agent-runtime';
import type { OperationToolSet } from '@lobechat/context-engine';
import { createVariableGenerators, gatherContextFacts } from '@lobechat/mecha';
import type { AgentShareVisitorContext } from '@lobechat/types';

import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { buildToolDiscoveryConfig } from '@/server/modules/AgentRuntime/executorHelpers';
import {
  createServerContextFactProviders,
  resolveServerConnectorFeatures,
} from '@/server/modules/Mecha/ContextEngineering/providers';

import { readDeviceTemplateInfo } from '../aiAgent/pipeline/deviceTemplateInfo';
import type { RunSettings } from '../aiAgent/pipeline/runSettings';
import type { ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import type { PromptDevice } from './frozenContext';
import type { PlanDeps, PlanInput, PlanTurn } from './plan';

interface VariablesInput {
  agentShareVisitor?: AgentShareVisitorContext;
  deps: PlanDeps;
  device?: PromptDevice;
  discovery: ToolDiscoveryResult;
  input: PlanInput;
  /** The run uses an explicit tool list. It sees no data of the user. */
  restricted: boolean;
  settings: RunSettings;
  tools: ToolDefinition[];
  turn: PlanTurn;
  workingDirectory?: string;
}

/** Ask the device once. A turn keeps the answer, so a device that goes offline
 * or a refreshed plan does not rewrite the instructions the model already has. */
export async function promptDevice(
  runFacts: PlanInput['runFacts'],
  discovery: ToolDiscoveryResult,
  known?: PromptDevice,
): Promise<PromptDevice | undefined> {
  const id = discovery.activeDeviceId;
  if (!id) return;
  if (known?.id === id) return known;
  return { id, systemInfo: await readDeviceTemplateInfo(runFacts, discovery) };
}

/** The values for the placeholders in the instructions of an activated tool.
 * They follow the rules of the ordinary prompt, which does not contain these
 * instructions. Read only what the text uses. Credentials come from another
 * service. */
export async function toolVariables(
  {
    agentShareVisitor,
    deps,
    device,
    discovery,
    input: run,
    restricted,
    settings,
    tools,
    turn,
    workingDirectory,
  }: VariablesInput,
  text: string,
) {
  const { db, userId, workspaceId } = deps;
  const { model, provider, topicId } = turn;
  const agent = run.agentConfig;
  const agentId = restricted ? undefined : run.resolvedAgentId;
  const operationId = turn.assistantMessageId;
  const operationToolSet: OperationToolSet = {
    enabledToolIds: [...new Set(tools.map((tool) => tool.namespace))],
    manifestMap: discovery.toolManifestMap,
    sourceMap: discovery.toolSourceMap,
    tools: [],
  };
  const { enabledToolIds } = operationToolSet;
  const providers = createServerContextFactProviders({
    ctx: {
      agentShareVisitor,
      operationId,
      serverDB: db,
      messageModel: deps.messageModel,
      senderTopic: deps.senderTopic,
      stepIndex: 0,
      topicId,
      userId: restricted ? undefined : userId,
      workspaceId,
    },
    documentIndexTurn: { cacheTtlMs: 0, messages: [], visibleMessages: [] },
    state: AgentRuntime.createInitialState({
      operationId,
      operationToolSet,
      origin: { agentId, topicId, userId, workspaceId },
    }),
  });
  const uses = (...names: string[]) => names.some((name) => text.includes(name));
  const { variables } = await gatherContextFacts(
    {
      activeDeviceId: discovery.activeDeviceId,
      agent,
      agentId,
      disabledPluginIds: run.disabledPluginIds,
      enabledToolIds,
      executionTarget: discovery.executionPlan?.target,
      features: resolveServerConnectorFeatures(),
      messages: [],
      shareVisitor: agentShareVisitor,
      toolDiscoveryConfig: buildToolDiscoveryConfig(operationToolSet, enabledToolIds),
      topicId,
      workspaceId,
    },
    // Only the lookups behind a variable. The other facts are separate blocks
    // of the ordinary prompt.
    {
      getUserInfo: providers.getUserInfo,
      ...(uses('topic_title') && { findTopic: providers.findTopic }),
      ...(uses('COMPOSIO_SERVICES_LIST') && {
        listConnectedConnectorIds: providers.listConnectedConnectorIds,
      }),
      ...(uses('CREDS_LIST') && { listCredentials: providers.listCredentials }),
      ...(uses('sandbox_uploaded_files') && { listSandboxFiles: providers.listSandboxFiles }),
      ...(uses('sandbox_workspace', 'sandbox_session_files') && {
        resolveSandboxPersistence: providers.resolveSandboxPersistence,
      }),
    },
  );
  return createVariableGenerators({
    model,
    provider,
    timezone: settings.userTimezone,
    variables: {
      ...device?.systemInfo,
      ...(workingDirectory && { workingDirectory }),
      ...variables,
      ...(variables.language && { locale: variables.language }),
    },
  });
}

export type ToolVariables = (text: string) => Promise<ReturnType<typeof createVariableGenerators>>;
