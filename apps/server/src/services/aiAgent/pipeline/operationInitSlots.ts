import { manifestBaseIdentifier } from '@lobechat/types';

import type { OperationInitSlots } from '@/server/services/agentRuntime/AgentRuntimeService/operationInitSlots';

import type { OperationPrepResult } from './operationPrep';
import type { ToolDiscoveryResult } from './toolDiscovery';

/**
 * Read the state slots off what the init produced. Shared by the send path,
 * which hands them to `createOperation`, and by a deferred init, which writes
 * them into the state its operation was created with.
 *
 * Awaits the credential listing last, so the read overlaps with whatever ran
 * since discovery started it.
 */
/**
 * Enabled tools that did not come from the agent's own plugin choice: the
 * run granted them itself (an internal injection such as the verifier's
 * verdict tool, an @-mention, a server default). Recorded on the tool set so
 * the dispatch check does not refuse them as "outside the custom tool set".
 */
export const grantedToolIdsOf = (
  enabledToolIds: string[] | undefined,
  configuredPluginIds: string[] | undefined,
  manifestMap: Record<
    string,
    { connector?: { identifier: string } | null; identifier: string }
  > = {},
) => {
  const configured = new Set(configuredPluginIds);
  // A configured connector is enabled as per-account rows (`github-3f9a…`);
  // compare by its base so a row stays the agent's own choice, not a grant
  // that would outlive the user revoking the connector mid-run.
  return (enabledToolIds ?? []).filter(
    (id) =>
      !configured.has(id) &&
      !configured.has(manifestBaseIdentifier(manifestMap[id] ?? { identifier: id })),
  );
};

// Only media flags belong in the lasting operation record. The full
// model facts are admission-local inputs to the context builder.
export function operationMediaCapabilities({
  audio,
  video,
  vision,
}: ToolDiscoveryResult['modelMediaCapabilities']) {
  return {
    ...(typeof audio === 'boolean' && { audio }),
    ...(typeof video === 'boolean' && { video }),
    ...(typeof vision === 'boolean' && { vision }),
  };
}

export const resolveOperationInitSlots = async ({
  discovery,
  initialContext,
  prep,
}: {
  discovery: ToolDiscoveryResult;
  initialContext: OperationPrepResult['initialContext'];
  prep: OperationPrepResult;
}): Promise<OperationInitSlots> => {
  const { executionPlan } = discovery;

  return {
    // A waking managed device is bound to the operation but not to the prep
    // above, so its tool calls go to it (and answer `DEVICE_WAKING` until it
    // is online) without any device RPC on the request path.
    activeDeviceId:
      discovery.activeDeviceId ??
      (executionPlan?.kind === 'device-wakeable' ? executionPlan.deviceId : undefined),
    activeDeviceScope: discovery.activeDeviceScope,
    agentGroup: discovery.operationAgentGroup,
    // Run context the context engine injects into the system message —
    // carried on the operation like `expertise`, not on the agent config.
    connectorOwnershipNote: discovery.connectorOwnershipNote,
    deviceSystemInfo:
      Object.keys(prep.deviceSystemInfo).length > 0 ? prep.deviceSystemInfo : undefined,
    executionPlan,
    expertise: prep.expertise,
    initialContext,
    initialMessages: prep.allMessages,
    modelCapabilities: {
      mediaCapabilities: operationMediaCapabilities(discovery.modelMediaCapabilities),
      // Read once during discovery: every LLM attempt of this run resolves its
      // parameters from here, so no step re-reads the bank, the user's model
      // row or the reasoning config — and none of them can change mid-run.
      modelFacts: discovery.modelFacts,
    },
    // Listed once during discovery: every step renders {{CREDS_LIST}} from
    // here instead of asking the Market API again.
    operationCredentials: await discovery.credentialFactsPromise,
    operationSkillSet: prep.operationSkillSet,
    projectInstructions: prep.projectInstructions,
    searchDecision: discovery.searchDecision,
    toolSet: {
      activatableToolIds: prep.activatableToolIds,
      deferredManifestMap: prep.deferredManifestMap,
      enabledToolIds: discovery.toolsResult.enabledToolIds,
      executorMap: discovery.toolExecutorMap,
      grantedToolIds: grantedToolIdsOf(
        discovery.toolsResult.enabledToolIds,
        discovery.configuredPluginIds,
        discovery.toolManifestMap,
      ),
      manifestMap: discovery.toolManifestMap,
      sourceMap: discovery.toolSourceMap,
      tools: discovery.tools,
    },
    userMemory: prep.userMemory,
  };
};

/**
 * The slots of an operation created without its init: nothing the init
 * produces, and the context step 0 is queued with until the worker has
 * assembled the real one.
 */
export const buildPendingInitSlots = ({
  assistantMessageId,
  operationId,
  parentMessageId,
}: {
  assistantMessageId: string;
  operationId: string;
  parentMessageId: string;
}): OperationInitSlots =>
  ({
    initialContext: {
      payload: { assistantMessageId, isFirstMessage: true, message: [], parentMessageId },
      phase: 'user_input',
      session: { messageCount: 0, sessionId: operationId, status: 'idle', stepCount: 0 },
    },
    modelCapabilities: {},
    toolSet: { enabledToolIds: [], manifestMap: {}, sourceMap: {}, tools: [] },
  }) as OperationInitSlots;
