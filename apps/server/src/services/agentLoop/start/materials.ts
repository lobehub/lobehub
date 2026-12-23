import type { AgentState } from '@lobechat/agent-runtime';
import type { ToolDiscoveryConfig } from '@lobechat/context-engine';
import isEqual from 'fast-deep-equal';

import { isLocalSandboxEnabled } from '@/helpers/executionTarget';
import type { ServerCallLlmContextBuildResult } from '@/server/modules/AgentRuntime/adapters/serverCallLlmContextBuilder';
import type { ServerCallLlmTooling } from '@/server/modules/AgentRuntime/adapters/serverCallLlmTooling';

import { withoutConnection } from '../host/runtime';
import type { buildPolicy } from './policy';
import { restrictedInstructions } from './policy';

type ContextInput = NonNullable<ServerCallLlmContextBuildResult['contextEngineInput']>;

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
) {
  const {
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
    additionalVariables: evaluated(additionalVariables),
    contextReplay: contextReplay && {
      actorId: contextReplay.actorId,
      executionBinding: contextReplay.executionBinding,
      runtimeContext: contextReplay.runtimeContext,
      sourceIdsByProvider: contextReplay.sourceIdsByProvider,
    },
    messages,
    ...(planTodo && { planTodo: plan }),
    toolDiscoveryNotes: discoveryNotes(toolDiscoveryConfig, plainDiscovery),
  };
}

/** What model parameters are resolved from for every request of the turn. */
export function modelMaterials(state: AgentState) {
  const agent = state.world?.agent;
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
    facts: state.modelRuntimeConfig?.modelFacts,
    mediaCapabilities:
      state.modelRuntimeConfig?.modelFacts?.mediaCapabilities ??
      state.modelRuntimeConfig?.mediaCapabilities,
    searchDecision: state.world?.searchDecision,
  };
}

/** What the engine needs to run tools on the device by itself. */
export function deviceRun(state: AgentState, { hosted }: { hosted: boolean }) {
  const agency = state.world?.agent?.agencyConfig;
  const execution = state.plan?.execution;
  return {
    disabledSkillIds: state.world?.disabledPluginIds ?? [],
    // A hook or an evaluation looks at each call, and those run on this server.
    ...(hosted && { hosted: true }),
    instructionPaths: (state.world?.projectInstructions ?? []).flatMap(({ path }) =>
      path ? [path] : [],
    ),
    // Always present: without it the engine refuses to run commands.
    sandbox: (execution && isLocalSandboxEnabled(agency, execution.target)) ?? null,
    sandboxNetwork: agency?.localSandboxNetwork === true,
    scope: state.principal?.actor?.deviceScope,
    skillNames: (state.plan?.skills?.skills ?? []).map(({ name }) => name),
  };
}

export interface MaterialsInput {
  apiMode?: string;
  built: ServerCallLlmContextBuildResult;
  /** Hooks or an evaluation watch the tool calls of this run. */
  hosted: boolean;
  policy: Awaited<ReturnType<typeof buildPolicy>>;
  state: AgentState;
  tooling: ServerCallLlmTooling;
  /** `sealToolRun`. */
  toolRun: string;
}

/** `TurnContext.materials_json`. The engine reads these names. */
export function buildMaterials(options: MaterialsInput) {
  const { apiMode, built, hosted, policy, state, tooling, toolRun } = options;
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
    input: contextInput(built.contextEngineInput, state.messages, tooling.toolDiscoveryConfig),
    model: modelMaterials(state),
    payload: { apiMode, toolChoice: state.toolChoice },
    policy,
    restricted: restrictedInstructions(state),
    toolRun,
  };
}

export type Materials = ReturnType<typeof buildMaterials>;
