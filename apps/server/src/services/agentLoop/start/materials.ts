import type { AgentState } from '@lobechat/agent-runtime';
import type { ToolDiscoveryConfig } from '@lobechat/context-engine';
import { renamedBuiltinTools, type RuntimeAdditionalContextFragment } from '@lobechat/types';
import isEqual from 'fast-deep-equal';

import { isLocalSandboxEnabled } from '@/helpers/executionTarget';
import type { ServerCallLlmContextBuildResult } from '@/server/modules/AgentRuntime/adapters/serverCallLlmContextBuilder';

import { withoutConnection } from '../host/runtime';
import type { CollectedRun } from './collect';
import { messagesBefore } from './conversation';
import type { buildPolicy } from './policy';
import { restrictedInstructions } from './policy';

export type ContextInput = NonNullable<ServerCallLlmContextBuildResult['contextEngineInput']>;

/** A placeholder's value may be a function the pipeline calls when it renders. */
const evaluated = (variables: ContextInput['additionalVariables']) =>
  variables &&
  Object.fromEntries(
    Object.entries(variables).map(([name, value]) => [
      name,
      typeof value === 'function' ? (value as () => unknown)() : value,
    ]),
  );

/** What LobeHub adds to the entries of the tool list, such as connected credentials. */
const discoveryNotes = (
  shown: ToolDiscoveryConfig | undefined,
  plain: ToolDiscoveryConfig | undefined,
) => {
  const own = new Map((plain?.availableTools ?? []).map((tool) => [tool.identifier, tool]));
  const notes = (shown?.availableTools ?? []).flatMap((tool) => {
    const before: Record<string, unknown> = { ...own.get(tool.identifier) };
    const added = Object.entries(tool).filter(([name, value]) => !isEqual(before[name], value));
    return added.length > 0 ? [[tool.identifier, Object.fromEntries(added)] as const] : [];
  });
  return notes.length > 0 ? Object.fromEntries(notes) : undefined;
};

/**
 * The input of the message pipeline without what the engine works out again
 * for every request: the conversation so far, the tools offered, and what the
 * model can do. `messages` are the ones the pipeline has not touched.
 */
export function contextInput(
  input: ContextInput,
  messages: unknown[],
  plainDiscovery: ToolDiscoveryConfig | undefined,
  /** Not one of the contexts of the run: it changes with the sandbox. */
  sandboxTail?: RuntimeAdditionalContextFragment,
) {
  const {
    additionalContexts,
    additionalVariables,
    attachmentPreviewFileIds: _previews,
    capabilities: _capabilities,
    contextReplay,
    enableAgentMode: _agentMode,
    forceFinish: _forceFinish,
    historyCount: _historyCount,
    messages: _messages,
    model: _model,
    modelDisplayName: _displayName,
    modelKnowledgeCutoff: _cutoff,
    planTodo,
    provider: _provider,
    toolDiscoveryConfig,
    toolsConfig: _tools,
    ...facts
  } = input;
  const { injectTodos: _injectTodos, ...plan } = (planTodo ?? {}) as Record<string, unknown>;

  return {
    ...facts,
    additionalContexts: additionalContexts?.filter((context) => context !== sandboxTail),
    additionalVariables: evaluated(additionalVariables),
    contextReplay: contextReplay && {
      actorId: contextReplay.actorId,
      executionBinding: contextReplay.executionBinding,
      runtimeContext: contextReplay.runtimeContext,
      sourceIdsByProvider: contextReplay.sourceIdsByProvider,
    },
    messages,
    ...(planTodo && { planTodo: plan }),
    // Messages and remembered permissions keep the names they were stored with.
    renamedTools: renamedBuiltinTools(),
    sandboxTail,
    toolDiscoveryNotes: discoveryNotes(toolDiscoveryConfig, plainDiscovery),
  };
}

/** What model parameters are resolved from for every request of the turn. */
export function modelMaterials({ built, executionFacts, state }: CollectedRun) {
  const agent = state.world?.agent;
  const config = state.modelRuntimeConfig;
  const stream = state.plan?.stream;
  return {
    agent: {
      chatConfig: {
        ...agent?.chatConfig,
        // An explicit choice of the caller wins over the agent's setting.
        ...(stream !== undefined && { enableStreaming: stream }),
      },
      id: agent?.id,
      preserveThinkingOverride: agent?.preserveThinkingOverride,
      subAgentChatConfigOverride: agent?.subAgentChatConfigOverride,
    },
    facts: executionFacts ?? config?.modelFacts,
    mediaCapabilities: executionFacts
      ? undefined
      : (config?.modelFacts?.mediaCapabilities ?? config?.mediaCapabilities),
    // The model is told what the user selected, not what serves it.
    ...(built.executionModel && {
      requested: {
        // The previous engine read the output limit and the deployment name here.
        cards: config?.modelFacts?.cards,
        model: config?.model,
        modelDisplayName: built.contextEngineInput?.modelDisplayName,
        modelKnowledgeCutoff: built.contextEngineInput?.modelKnowledgeCutoff,
      },
    }),
    searchDecision: state.world?.searchDecision,
  };
}

/** What the engine needs to run tools on the device by itself. */
export function deviceRun(state: AgentState, { hosted }: { hosted: boolean }) {
  const agency = state.world?.agent?.agencyConfig;
  const execution = state.plan?.execution;
  return {
    // What the devices of the conversation are compared with later.
    binding: state.binding?.executionBinding ?? null,
    disabledSkillIds: state.world?.disabledPluginIds ?? [],
    // A hook or an evaluation looks at each call, and those run on this server.
    ...(hosted && { hosted: true }),
    instructionPaths: (state.world?.projectInstructions ?? []).flatMap(({ path }) =>
      path ? [path] : [],
    ),
    // Without it or the binding the engine leaves every call to this server.
    sandbox: (execution && isLocalSandboxEnabled(agency, execution.target)) ?? null,
    sandboxNetwork: agency?.localSandboxNetwork === true,
    scope: state.principal?.actor?.deviceScope,
    skillNames: (state.plan?.skills?.skills ?? []).map(({ name }) => name),
  };
}

export interface MaterialsInput extends CollectedRun {
  apiMode?: string;
  /** Hooks or an evaluation watch the tool calls of this run. */
  hosted: boolean;
  policy: Awaited<ReturnType<typeof buildPolicy>>;
}

/** `TurnContext.materials_json` without `toolRun`. The engine reads these names. */
export function buildMaterials(options: MaterialsInput) {
  const { apiMode, built, hosted, policy, state, tooling } = options;
  if (!built.contextEngineInput) throw new Error('A turn cannot start without an agent');
  const deferred = state.operationToolSet?.deferredManifestMap;

  return {
    // Tools the conversation activated before this turn.
    activatedStepTools: state.activatedStepTools?.map(({ manifest: _manifest, ...tool }) => tool),
    deferredManifests:
      deferred &&
      Object.fromEntries(
        Object.entries(deferred).map(([id, manifest]) => [id, withoutConnection(manifest)]),
      ),
    deviceRun: deviceRun(state, { hosted }),
    execution: state.plan?.execution,
    input: contextInput(
      built.contextEngineInput,
      messagesBefore(state),
      tooling.toolDiscoveryConfig,
      built.sandboxTail,
    ),
    model: modelMaterials(options),
    payload: { apiMode, toolChoice: state.toolChoice },
    policy,
    restricted: restrictedInstructions(state),
  };
}

export type Materials = ReturnType<typeof buildMaterials>;
