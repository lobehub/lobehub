import { type AgentState, persistActivatedTools } from '@lobechat/agent-runtime';
import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import { CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { DashboardIdentifier } from '@lobechat/builtin-tool-dashboard';
import {
  GroupAgentBuilderApiName,
  GroupAgentBuilderIdentifier,
} from '@lobechat/builtin-tool-group-agent-builder';
import { LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import { getSlicedMessages } from '@lobechat/context-engine';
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
import { bindActivatedDevice } from '@/server/services/agentRuntime/AgentRuntimeService/executeStep/deviceBinding';
import { computeDeviceContext } from '@/server/services/agentRuntime/AgentRuntimeService/runtimeFactory';
import { stepChangedCredentials } from '@/server/services/agentRuntime/credentialFacts';
import { redisService } from '@/server/services/redis';

import type { FinishedCall, MergeMaterials, RefreshMaterials } from '../host/refresh';
import { type LiveFacts, openToolRun, sealToolRun, type ToolRunFacts } from '../host/runtime';
import { sha256 } from '../host/seal';
import { toolState } from '../host/toolRun';
import type { CollectedRun } from './collect';
import { readConversation } from './conversation';
import { noteFollowUpSettings } from './followUpSettings';
import { type ContextInput, contextInput, type Materials } from './materials';
import { buildPolicy, mentionedIds } from './policy';

type Input = Materials['input'];
type Policy = Materials['policy'];
type Turn = Pick<FinishedCall, 'operation' | 'run' | 'step'>;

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
  'sandboxTail',
  'toolDiscoveryNotes',
  'workspaceContext',
] as const satisfies (keyof Input)[];
type LiveInput = Partial<Pick<Input, (typeof live)[number]>>;

const digest = (value: unknown) => sha256(JSON.stringify(value ?? null)).slice(0, 16);

/** A change that was noted on a message the history limit cut off never reached the model. */
const sandboxNotes = (input: ContextInput | undefined) => {
  if (!input?.sandboxChanges) return;
  const { enableHistoryCount, historyCount, messages, sandboxChanges } = input;
  return getSlicedMessages(messages, { enableHistoryCount, historyCount }).flatMap(({ id }) =>
    id in sandboxChanges ? [id as string] : [],
  );
};

/** What a later look at the live facts needs to find out what is new. */
export function liveFacts(
  { built, state, tooling }: CollectedRun,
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
    sandboxNotedOn: sandboxNotes(built.contextEngineInput),
    sent: {
      ...Object.fromEntries(live.map((name) => [name, digest(input[name])])),
      policy: digest(policy),
    },
    widgetVersions: policy.widgets.map(({ version }) => version),
  };
}

/** A snapshot is only used again while no newer summary replaced the history. */
const pinnedTurn = (snapshot: unknown, noted: string[] = []) => {
  const id = (snapshot as { compressionId?: string } | undefined)?.compressionId;
  return {
    cacheTtlMs: 0,
    messages: [
      ...(id ? [{ id, role: 'compressedGroup' }] : []),
      ...noted.map((message) => ({ id: message, role: 'user' })),
    ],
  };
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

/** The device a call made the run work on, when it is another one than before. */
async function pickedDevice(call: FinishedCall) {
  const state = toolState(call);
  const before = state.binding?.device?.id;
  await bindActivatedDevice(
    {
      computeDeviceContext: (current: AgentState, messages?: UIChatMessage[]) =>
        computeDeviceContext({ messageModel: undefined as never }, current, messages),
    },
    state,
    [resultMessage(call)],
  );
  const device = state.binding?.device;
  if (!device?.id || device.id === before) return;
  return { ...device, scope: state.principal?.actor?.deviceScope };
}

/** The same turn, at work on another device. */
const onDevice = <T extends Turn>(
  turn: T,
  picked?: Awaited<ReturnType<typeof pickedDevice>>,
): T => {
  if (!picked) return turn;
  const { scope, ...device } = picked;
  return { ...turn, step: { ...turn.step, device, deviceScope: scope } };
};

/** The state the previous engine would build the next request from. */
async function stateAfter(turn: Turn, facts: LiveFacts, call?: FinishedCall): Promise<AgentState> {
  const { run } = turn;
  const state = toolState(turn);
  const { agentId, threadId, topicId } = state.origin!;
  if (call)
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
          data: call.result,
          isSuccess: call.result.success,
          toolCall: call.request as never,
          toolCallId: call.request.toolCallId,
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

interface LiveQuestion {
  /** The one that just ended. The engine has not written its row yet. */
  call?: FinishedCall;
  /** A document that is gone takes back what the conversation read of it. */
  documents: boolean;
  /** Go shows the to-dos of the start until it is told otherwise. */
  plans: boolean;
  /** Nothing else is looked up. */
  sandboxOnly?: boolean;
}

/** Reads the live facts again, the way the next step of the previous engine would. */
async function readLive(
  db: LobeChatDatabase,
  turn: Turn,
  facts: LiveFacts,
  { call, documents, plans, sandboxOnly }: LiveQuestion,
): Promise<LiveInput> {
  const { operation, run, step } = turn;
  const { userId } = operation;
  const workspaceId = operation.workspaceId ?? undefined;
  const state = await stateAfter(turn, facts, call);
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

  const messages = [
    ...(documents ? await readConversation({ db, messageModel, userId }, state) : []),
    ...(step.currentTodos
      ? [{ content: '', pluginState: { todos: { items: step.currentTodos } }, role: 'tool' }]
      : []),
    ...(call ? [resultMessage(call)] : []),
  ] as UIChatMessage[];

  const providers = createServerContextFactProviders({ ctx, state });
  let listed = false as boolean;
  const sandbox = createSandboxContextResolver({
    agentId: operation.agentId ?? undefined,
    ctx,
    state,
    turn: pinnedTurn(state.binding?.sandboxContext, facts.sandboxNotedOn),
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
  if (
    call?.request.identifier === GroupAgentBuilderIdentifier &&
    call.request.apiName === GroupAgentBuilderApiName.createGroup &&
    typeof call.result.state?.groupId === 'string'
  )
    wanted.editingGroupId = call.result.state.groupId;

  const all = sandbox.wrap({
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
  });
  const { listSandboxFiles, resolveSandboxPersistence } = all;
  const gathered = await gatherContextFacts(
    wanted,
    sandboxOnly ? { listSandboxFiles, resolveSandboxPersistence } : all,
  );
  const { tail } = await sandbox.finish();
  if (sandboxOnly) return { sandboxTail: tail };
  const input = contextInput(
    {
      ...factsInput(gathered, state),
      planTodo: gathered.step.planTodo,
      toolDiscoveryConfig: gathered.toolDiscoveryConfig,
    } as unknown as ContextInput,
    [],
    facts.discovery,
    tail,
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

const policyOf = (db: LobeChatDatabase, { operation, run }: Turn, widgetVersions: string[]) => {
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
    widgetVersions,
  );
};

/** Versions of widgets the model can have learned from this call. */
async function readPolicy(db: LobeChatDatabase, call: FinishedCall, facts: LiveFacts) {
  const { request, result, run } = call;
  if (!run.tools.knownIds.includes(DashboardIdentifier)) return;
  const ids = mentionedIds([request.argumentsJson, result.content, result.state]).filter(
    (id) => !facts.widgetVersions.includes(id),
  );
  if (ids.length === 0) return;
  return policyOf(db, call, [...facts.widgetVersions, ...ids]);
}

/**
 * What a finished call changed in the materials of its turn. The previous
 * engine looks everything up again before each request. Only tools of LobeHub
 * change most of it, so all is read after those, and the sandbox after any tool
 * that ran on this server.
 */
export const materialsRefresher =
  (db: LobeChatDatabase): RefreshMaterials =>
  async (call, deployment) => {
    const { late, operation, request, result, run } = call;
    if (!run.live) return;
    const device = await pickedDevice(call);
    if (device) await noteFollowUpSettings(db, operation.id, { deviceId: device.id! });
    const facts: LiveFacts = {
      ...run.live,
      // From here on the list is read where it is kept.
      ...(stepChangedCredentials({ payload: { toolCall: request } }) && { credentials: undefined }),
    };
    const [input, policy] = await Promise.all([
      request.source === 'builtin'
        ? readLive(db, onDevice(call, device), facts, {
            call,
            documents: request.identifier === AgentDocumentsIdentifier,
            // A child does not touch them, and others may have by the time it ends.
            plans: !late && (request.identifier === LobeAgentIdentifier || !!result.state?.todos),
          })
        : // A person may add files to the sandbox at any time.
          readLive(db, onDevice(call, device), facts, {
            call,
            documents: false,
            plans: false,
            sandboxOnly: true,
          }),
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
    if (changed.length === 0 && !newPolicy && !device && facts.credentials === run.live.credentials)
      return;

    const next: ToolRunFacts = {
      ...run,
      live: {
        ...facts,
        sent,
        ...(newPolicy && { widgetVersions: newPolicy.widgets.map(({ version }) => version) }),
      },
    };
    return {
      ...(device && { device }),
      ...(changed.length > 0 && { input: Object.fromEntries(changed) }),
      ...(newPolicy && { policy: newPolicy }),
      toolRun: await sealToolRun(deployment, operation.id, next),
    };
  };

/**
 * One patch in place of those that calls of one batch gave side by side. Each
 * call knew nothing of the others: a tool one of them activated shows nothing of
 * a credential another one saved. The engine has written all their rows by now.
 */
export const materialsMerger =
  (db: LobeChatDatabase): MergeMaterials =>
  async ({ patches, ...turn }, deployment) => {
    const { operation, run } = turn;
    // Without them no call gave a patch.
    if (!run.live) return {};
    const runs = await Promise.all(
      patches.flatMap(({ toolRun }) =>
        typeof toolRun === 'string' ? [openToolRun(deployment, operation.id, toolRun)] : [],
      ),
    );
    const told: LiveInput = Object.assign({}, ...patches.map(({ input }) => input));
    const device = patches.findLast((patch) => patch.device)?.device as Awaited<
      ReturnType<typeof pickedDevice>
    >;
    const lives = [run.live, ...runs.flatMap(({ live }) => live ?? [])];
    const facts: LiveFacts = {
      ...run.live,
      credentials: lives.every(({ credentials }) => credentials) ? run.live.credentials : undefined,
      widgetVersions: [...new Set(lives.flatMap(({ widgetVersions }) => widgetVersions))],
    };
    const [found, newPolicy] = await Promise.all([
      readLive(db, onDevice(turn, device), facts, {
        documents: 'revokedDocumentReads' in told,
        plans: 'planTodo' in told,
      }),
      patches.some(({ policy }) => policy) ? policyOf(db, turn, facts.widgetVersions) : undefined,
    ]);
    const input = Object.fromEntries(
      Object.entries({ ...told, ...found })
        .filter(([name, value]) => name in told || digest(value) !== facts.sent[name])
        .map(([name, value]) => [name, value ?? null]),
    );
    const next: ToolRunFacts = {
      ...run,
      live: {
        ...facts,
        sent: {
          ...facts.sent,
          ...Object.fromEntries(
            Object.entries(input).map(([name, value]) => [name, digest(value)]),
          ),
          ...(newPolicy && { policy: digest(newPolicy) }),
        },
      },
    };
    return {
      ...(device && { device }),
      ...(Object.keys(input).length > 0 && { input }),
      ...(newPolicy && { policy: newPolicy }),
      toolRun: await sealToolRun(deployment, operation.id, next),
    };
  };
