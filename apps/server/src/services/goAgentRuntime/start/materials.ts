import type { AgentState, SandboxContextSnapshot } from '@lobechat/agent-runtime';
import type { ToolDiscoveryConfig } from '@lobechat/context-engine';
import { renamedBuiltinTools, type RuntimeAdditionalContextFragment } from '@lobechat/types';
import isEqual from 'fast-deep-equal';

import { isLocalSandboxEnabled } from '@/helpers/executionTarget';
import {
  attachedFiles,
  documentScopeOf,
} from '@/server/modules/AgentRuntime/adapters/attachedFiles';
import type { ServerCallLlmContextBuildResult } from '@/server/modules/AgentRuntime/adapters/serverCallLlmContextBuilder';
import { mayHaveRunContext } from '@/server/services/aiAgent/runContext';

import { withoutConnection } from '../host/runtime';
import type { CollectedRun } from './collect';
import { messagesBefore } from './conversation';
import type { buildPolicy } from './policy';
import { restrictedInstructions } from './policy';
import { visitorFenceOf } from './shareVisitor';

export type ContextInput = NonNullable<ServerCallLlmContextBuildResult['contextEngineInput']>;

/** A placeholder's value may be a function the pipeline calls when it renders. */
const evaluated = (variables: Record<string, unknown> = {}, ofSandbox = false) =>
  Object.fromEntries(
    Object.entries(variables)
      .filter(([name]) => name.startsWith('sandbox_') === ofSandbox)
      .map(([name, value]) => [name, typeof value === 'function' ? value() : value]),
  ) as Record<string, unknown>;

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

/** What a request tells of the sandbox. */
export interface SandboxMaterials {
  /** Changes since the snapshot, by the user message that tells of them. */
  changes?: ContextInput['sandboxChanges'];
  /** Only this server reads it: what the next look compares with. */
  snapshot?: SandboxContextSnapshot;
  /** The changes that no message tells of yet. It goes behind all other contexts. */
  tail?: RuntimeAdditionalContextFragment;
  /** What the placeholders of its instructions stand for. */
  variables: Record<string, unknown>;
}

export const sandboxMaterials = (
  variables: Record<string, unknown> | undefined,
  told: Omit<SandboxMaterials, 'variables'>,
): SandboxMaterials => ({ ...told, variables: evaluated(variables, true) });

/** The summary the documents and skills were listed after, if there is one. */
export const summaryOf = (messages: { id?: string; role?: string }[] = []) =>
  messages.findLast(({ role }) => role === 'compressedGroup')?.id;

/**
 * The input of the message pipeline without what the engine works out again
 * for every request: the conversation so far, the tools offered, the sandbox, and
 * what the model can do. `messages` are the ones the pipeline has not touched.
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
    sandboxChanges: _sandbox,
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
    // Messages and remembered permissions keep the names they were stored with.
    renamedTools: renamedBuiltinTools(),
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

/** Placeholders whose values the previous engine read again for every request. */
const liveVariables = [
  'COMPOSIO_SERVICES_LIST',
  'CREDS_LIST',
  'language',
  'locale',
  'topic_title',
  'username',
];

/**
 * Files of the agent that other people in the conversation must not see. Somebody
 * may change which they are during the run, so the engine gets all of them, and
 * asks for the names before every request.
 */
export function hiddenAttachments(state: AgentState, { knowledge }: ContextInput) {
  if (state.principal?.actor?.isolatedVisitorUserId) return;
  const scope = documentScopeOf({}, state);
  const all = attachedFiles(state.world?.agent?.files) ?? [];
  if (scope.type !== 'ordinary' || !scope.excludePrivate || all.length === 0) return;
  const shown = new Map(knowledge?.fileContents?.map((file) => [file.fileId, file]));
  return {
    hiddenFiles: all.flatMap(({ fileId }) => (shown.has(fileId) ? [] : [fileId])),
    // Keep the resolved text and parse errors when the engine checks visibility again.
    knowledge: { ...knowledge, fileContents: all.map((file) => shown.get(file.fileId) ?? file) },
  };
}

/** What the engine needs to run tools on the device by itself. */
export function deviceRun(state: AgentState, { hosted }: { hosted: boolean }) {
  const agency = state.world?.agent?.agencyConfig;
  const execution = state.plan?.execution;
  const visitorFence = visitorFenceOf(state.principal?.actor?.shareVisitor);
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
    // A visitor on a cloud machine: every call the engine sends there goes behind this.
    ...(visitorFence && { visitorFence }),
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
  const { apiMode, built, hosted, policy, sandbox, state, stored, tooling } = options;
  const { contextEngineInput, sandboxTail } = built;
  if (!contextEngineInput) throw new Error('A turn cannot start without an agent');
  const deferred = state.operationToolSet?.deferredManifestMap;
  const hidden = hiddenAttachments(state, contextEngineInput);

  return {
    // Tools the conversation activated before this turn.
    activatedStepTools: state.activatedStepTools?.map(({ manifest: _manifest, ...tool }) => tool),
    // The engine reminds such a run to post updates.
    ...(state.origin?.trigger === 'channel' &&
      !state.origin.lineage?.isSubAgent && { channelRun: { startedAt: state.createdAt } }),
    deferredManifests:
      deferred &&
      Object.fromEntries(
        Object.entries(deferred).map(([id, manifest]) => [id, withoutConnection(manifest)]),
      ),
    deviceRun: deviceRun(state, { hosted }),
    execution: state.plan?.execution,
    input: {
      ...contextInput(
        {
          ...contextEngineInput,
          additionalContexts: contextEngineInput.additionalContexts?.filter(
            (context) => context !== sandboxTail,
          ),
        },
        messagesBefore(state),
        tooling.toolDiscoveryConfig,
      ),
      ...hidden,
    },
    // What else can change without a call. The engine asks for it while the
    // request shows it to the model.
    live: !state.principal?.actor?.isolatedVisitorUserId && {
      // The caller of an API run may also give it a first context at any time.
      always: [
        ...(mayHaveRunContext(state) ? ['additionalContexts'] : []),
        ...(hidden ? ['hiddenFiles'] : []),
      ],
      variables: liveVariables,
    },
    // With this the engine asks for what the previous one looked up again before
    // every request. It never did so for a visitor that sees nothing of the owner.
    lookup: !state.principal?.actor?.isolatedVisitorUserId && {
      compressionId: summaryOf(contextEngineInput.messages),
    },
    model: modelMaterials(options),
    payload: { apiMode, toolChoice: state.toolChoice },
    policy,
    restricted: restrictedInstructions(state),
    sandbox: sandboxMaterials(contextEngineInput.additionalVariables, {
      changes: contextEngineInput.sandboxChanges,
      snapshot: sandbox,
      tail: sandboxTail,
    }),
    storedMessages: stored,
  };
}

export type Materials = ReturnType<typeof buildMaterials>;
