import { type AgentState, persistActivatedTools } from '@lobechat/agent-runtime';
import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import { CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { DashboardIdentifier } from '@lobechat/builtin-tool-dashboard';
import {
  GroupAgentBuilderApiName,
  GroupAgentBuilderIdentifier,
} from '@lobechat/builtin-tool-group-agent-builder';
import { LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import { RemoteDeviceIdentifier } from '@lobechat/builtin-tool-remote-device';
import { gatherContextFacts } from '@lobechat/mecha';
import type { UIChatMessage } from '@lobechat/types';

import { MessageModel } from '@/database/models/message';
import type { LobeChatDatabase } from '@/database/type';
import {
  contextFactRequest,
  factsInput,
} from '@/server/modules/AgentRuntime/adapters/serverContextFacts';
import type { RuntimePromptContext } from '@/server/modules/AgentRuntime/context';
import { resolveRunActiveDeviceId } from '@/server/modules/AgentRuntime/executors/resolveRunActiveDeviceId';
import { createServerContextFactProviders } from '@/server/modules/Mecha/ContextEngineering/providers';
import { createSandboxContextResolver } from '@/server/modules/Mecha/ContextEngineering/providers/sandboxContext';
import { stepChangedCredentials } from '@/server/services/agentRuntime/credentialFacts';
import { redisService } from '@/server/services/redis';

import type { FinishedCall, RefreshMaterials } from '../host/refresh';
import { type LiveFacts, sealToolRun, type ToolRunFacts } from '../host/runtime';
import { sha256 } from '../host/seal';
import { toolState } from '../host/toolRun';
import type { CollectedRun } from './collect';
import { readConversation } from './conversation';
import { noteDevice } from './followUpDevice';
import { type ContextInput, contextInput, type Materials } from './materials';
import { buildPolicy, mentionedIds } from './policy';

type Input = Materials['input'];
type Policy = Materials['policy'];

/** What the previous engine looks up again for every request. */
const live = [
  'additionalVariables',
  'agentAccountContext',
  'agentBuilderContext',
  'agentDocuments',
  'agentManagementContext',
  'groupAgentBuilderContext',
  'planTodo',
  'revokedDocumentReads',
  'toolDiscoveryNotes',
  'workspaceContext',
] as const satisfies (keyof Input)[];
type LiveInput = Partial<Pick<Input, (typeof live)[number]>>;

const digest = (value: unknown) => sha256(JSON.stringify(value ?? null)).slice(0, 16);

/** What a later look at the live facts needs to find out what is new. */
export function liveFacts(
  { state, tooling }: CollectedRun,
  input: Input,
  policy: Policy,
): LiveFacts {
  const tools = tooling.toolDiscoveryConfig?.availableTools;
  return {
    credentials: state.operationCredentials,
    discovery: tools && {
      // Only the text of this one depends on what is connected.
      availableTools: tools.map((tool) =>
        tool.identifier === CredsIdentifier
          ? tool
          : { description: '', identifier: tool.identifier, name: '' },
      ),
    },
    enabledIds: tooling.resolved.enabledToolIds,
    mentionedAgents: (state as any).initialContext?.initialContext?.mentionedAgents,
    sent: {
      ...Object.fromEntries(live.map((name) => [name, digest(input[name])])),
      policy: digest(policy),
    },
    widgetVersions: policy.widgets.map(({ version }) => version),
  };
}

/** A snapshot is only used again while no newer summary replaced the history. */
const pinnedTurn = (snapshot: unknown) => {
  const id = (snapshot as { compressionId?: string } | undefined)?.compressionId;
  return { cacheTtlMs: 0, messages: id ? [{ id, role: 'compressedGroup' }] : [] };
};

/** What the rules of the context look for in a finished call. */
const resultMessage = ({ request, result }: FinishedCall) =>
  ({
    content: result.content,
    plugin: { apiName: request.apiName, identifier: request.identifier },
    pluginState: result.state,
    role: 'tool',
    tool_call_id: request.toolCallId,
  }) as UIChatMessage;

/** The state the previous engine would build the next request from. */
async function stateAfter(call: FinishedCall, facts: LiveFacts): Promise<AgentState> {
  const { request, result, run } = call;
  const state = toolState(call);
  const { agentId, threadId, topicId } = state.origin!;
  persistActivatedTools({
    effectiveManifestMap: {},
    newState: Object.assign(state, {
      operationToolSet: {
        ...state.operationToolSet!,
        deferredManifestMap: Object.fromEntries(run.tools.knownIds.map((id) => [id, {}])),
      },
    }),
    results: [
      {
        data: result,
        isSuccess: result.success,
        toolCall: request as never,
        toolCallId: request.toolCallId,
      },
    ],
    stepCount: 0,
  });
  return Object.assign(state, {
    binding: {
      ...state.binding,
      sandboxContext:
        agentId && topicId
          ? await redisService.sandboxContext.get({ agentId, threadId, topicId })
          : undefined,
    },
    initialContext: { initialContext: { mentionedAgents: facts.mentionedAgents } },
    operationCredentials: facts.credentials,
  });
}

/** Reads the live facts again, the way the next step of the previous engine would. */
async function readLive(
  db: LobeChatDatabase,
  call: FinishedCall,
  facts: LiveFacts,
): Promise<LiveInput> {
  const { late, operation, request, result, run, step } = call;
  const { userId } = operation;
  const workspaceId = operation.workspaceId ?? undefined;
  const state = await stateAfter(call, facts);
  const visitor = run.principal?.actor?.shareVisitor;
  const messageModel = new MessageModel(db, userId, workspaceId, undefined, {
    includeShareVisitor: !!visitor || !!operation.appContext?.channelBinding,
  });
  const ctx = {
    agentShareVisitor: visitor,
    messageModel,
    operationId: operation.id,
    serverDB: db,
    stepIndex: 0,
    topicId: operation.topicId ?? undefined,
    userId,
    workspaceId,
  } as RuntimePromptContext;

  // Go shows the to-dos of the start until it is told otherwise.
  // A child does not touch them, and others may have by the time it ends.
  const plans = !late && (request.identifier === LobeAgentIdentifier || !!result.state?.todos);
  // A document that is gone takes back what the conversation read of it.
  const documents = request.identifier === AgentDocumentsIdentifier;
  const messages = [
    ...(documents ? await readConversation({ db, messageModel, userId }, state) : []),
    ...(step.currentTodos
      ? [{ content: '', pluginState: { todos: { items: step.currentTodos } }, role: 'tool' }]
      : []),
    resultMessage(call),
  ] as UIChatMessage[];

  const turn = pinnedTurn(state.binding?.sandboxContext);
  const providers = createServerContextFactProviders({ ctx, state });
  let listed = false as boolean;
  const sandbox = createSandboxContextResolver({
    agentId: operation.agentId ?? undefined,
    ctx,
    state,
    turn,
  });
  const wanted = await contextFactRequest({
    activeDeviceId: resolveRunActiveDeviceId(state),
    ctx,
    enabledToolIds: [
      ...new Set([...facts.enabledIds, ...(state.activatedStepTools ?? []).map(({ id }) => id)]),
    ],
    executionTarget: run.plan?.execution?.target,
    messages,
    state,
    toolDiscoveryConfig: facts.discovery,
  });
  // The row of this call is not written yet.
  if (
    request.identifier === GroupAgentBuilderIdentifier &&
    request.apiName === GroupAgentBuilderApiName.createGroup &&
    typeof result.state?.groupId === 'string'
  )
    wanted.editingGroupId = result.state.groupId;

  const gathered = await gatherContextFacts(
    wanted,
    sandbox.wrap({
      ...providers,
      findAgentDocument: undefined,
      listAgentDocumentChanges: undefined,
      listAgentDocuments: async (agentId) => {
        const { threadId, topicId } = operation;
        const agentDocumentIndex =
          topicId &&
          (await redisService.agentDocumentIndex.get({
            agentId,
            threadId: threadId ?? undefined,
            topicId,
          }));
        // Without the list the turn started with, a new one would change the
        // beginning of the prompt.
        if (!agentDocumentIndex) return;
        const documents = await createServerContextFactProviders({
          ctx,
          documentIndexTurn: pinnedTurn(agentDocumentIndex),
          state: { ...state, binding: { ...state.binding, agentDocumentIndex } as never },
        }).listAgentDocuments?.(agentId);
        listed = true;
        return documents;
      },
      ...(!plans && { getPlanDocument: undefined }),
    }),
  );
  const input = contextInput(
    {
      ...factsInput(gathered, state),
      planTodo: gathered.step.planTodo,
      toolDiscoveryConfig: gathered.toolDiscoveryConfig,
    } as unknown as ContextInput,
    [],
    facts.discovery,
  );
  const { agentDocuments, planTodo, revokedDocumentReads, ...others } = Object.fromEntries(
    live.map((name) => [name, input[name]]),
  ) as LiveInput;
  return {
    ...others,
    ...(listed && { agentDocuments }),
    ...(plans && { planTodo }),
    ...(documents && { revokedDocumentReads }),
  };
}

/** Versions of widgets the model can have learned from this call. */
async function readPolicy(db: LobeChatDatabase, call: FinishedCall, facts: LiveFacts) {
  const { operation, request, result, run } = call;
  if (!run.tools.knownIds.includes(DashboardIdentifier)) return;
  const ids = mentionedIds([request.argumentsJson, result.content, result.state]).filter(
    (id) => !facts.widgetVersions.includes(id),
  );
  if (ids.length === 0) return;
  const { topicId, trigger, userId, workspaceId } = operation;
  return buildPolicy(
    {
      db,
      topicId: topicId ?? undefined,
      trigger: trigger ?? undefined,
      userId,
      workspaceId: workspaceId ?? undefined,
    },
    run,
    [...facts.widgetVersions, ...ids],
  );
}

/**
 * What a finished call changed in the materials of its turn. The previous
 * engine looks everything up again before each request. Only tools of LobeHub
 * change any of it, so it is read after those.
 */
export const materialsRefresher =
  (db: LobeChatDatabase): RefreshMaterials =>
  async (call, deployment) => {
    const { late, operation, request, result, run } = call;
    if (!run.live) return;
    if (request.identifier === RemoteDeviceIdentifier && result.success) {
      const { metadata } = (result.state ?? {}) as { metadata?: { activeDeviceId?: string } };
      if (metadata?.activeDeviceId) await noteDevice(db, operation.id, metadata.activeDeviceId);
    }
    const facts: LiveFacts = {
      ...run.live,
      // From here on the list is read where it is kept.
      ...(stepChangedCredentials({ payload: { toolCall: request } }) && { credentials: undefined }),
    };
    const [input, policy] = await Promise.all([
      request.source === 'builtin' ? readLive(db, call, facts) : ({} as LiveInput),
      readPolicy(db, call, facts),
    ]);

    // Calls that ended meanwhile may have sent other values than this one knows.
    const sent = late ? {} : { ...facts.sent };
    const isNew = (name: string, value: unknown) => {
      const known = sent[name];
      sent[name] = digest(value);
      return sent[name] !== known;
    };
    const changed = Object.entries(input).flatMap(([name, value]) =>
      isNew(name, value) ? [[name, value ?? null] as const] : [],
    );
    const newPolicy = policy && isNew('policy', policy) ? policy : undefined;
    if (changed.length === 0 && !newPolicy && facts.credentials === run.live.credentials) return;

    const next: ToolRunFacts = {
      ...run,
      live: {
        ...facts,
        sent,
        ...(newPolicy && { widgetVersions: newPolicy.widgets.map(({ version }) => version) }),
      },
    };
    return {
      ...(changed.length > 0 && { input: Object.fromEntries(changed) }),
      ...(newPolicy && { policy: newPolicy }),
      toolRun: await sealToolRun(deployment, operation.id, next),
    };
  };
