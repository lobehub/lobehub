import { type AgentState, persistActivatedTools } from '@lobechat/agent-runtime';
import {
  AgentDocumentsApiName,
  AgentDocumentsIdentifier,
} from '@lobechat/builtin-tool-agent-documents';
import { CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { DashboardIdentifier } from '@lobechat/builtin-tool-dashboard';
import {
  GroupAgentBuilderApiName,
  GroupAgentBuilderIdentifier,
} from '@lobechat/builtin-tool-group-agent-builder';
import { LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import {
  type AgentContextDocument,
  agentDocumentsFromSnapshot,
  reusablePinnedAgentDocumentIndex,
} from '@lobechat/context-engine/agent-document';
import { type ContextFactProviders, gatherContextFacts } from '@lobechat/mecha';
import type { UIChatMessage } from '@lobechat/types';
import { pick } from 'es-toolkit/compat';

import { MessageModel } from '@/database/models/message';
import type { LobeChatDatabase } from '@/database/type';
import { listHiddenAttachments } from '@/server/modules/AgentRuntime/adapters/attachedFiles';
import {
  contextFactRequest,
  factsInput,
} from '@/server/modules/AgentRuntime/adapters/serverContextFacts';
import type { RuntimePromptContext } from '@/server/modules/AgentRuntime/context';
import { resolveRunActiveDeviceId } from '@/server/modules/AgentRuntime/executors/resolveRunActiveDeviceId';
import { createServerContextFactProviders } from '@/server/modules/Mecha/ContextEngineering/providers';
import { bindActivatedDevice } from '@/server/services/agentRuntime/AgentRuntimeService/executeStep/deviceBinding';
import { computeDeviceContext } from '@/server/services/agentRuntime/AgentRuntimeService/runtimeFactory';
import { stepChangedCredentials } from '@/server/services/agentRuntime/credentialFacts';
import { redisService } from '@/server/services/redis';
import { timeFunctions, timePart } from '@/server/utils/workTimings';

import type { ContextLook, FinishedCall, MergeMaterials, RefreshMaterials } from '../host/refresh';
import { type LiveFacts, openToolRun, sealToolRun, type ToolRunFacts } from '../host/runtime';
import { sha256 } from '../host/seal';
import { toolState } from '../host/toolRun';
import { logWhenSlow, slowReadMs } from '../slowWork';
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
  'toolDiscoveryNotes',
  'workspaceContext',
] as const satisfies (keyof Input)[];
type LiveInput = Partial<Pick<Input, (typeof live)[number]>>;

/**
 * Where the facts come from that the engine asks for because a request shows
 * them. Nothing else is read then.
 */
const lookups = {
  additionalContexts: [],
  additionalVariables: ['findTopic', 'getUserInfo', 'listConnectedConnectorIds', 'listCredentials'],
  agentAccountContext: ['listAgentAccountContext'],
  agentBuilderContext: [
    'getAgentDefinition',
    'listConnectedConnectorIds',
    'listUninstalledBuiltinIds',
  ],
  agentDocuments: ['listAgentDocuments'],
  agentManagementContext: [
    'listCustomPlugins',
    'listEnabledProviders',
    'listGatedToolIds',
    'listRecentAgents',
  ],
  documentReferences: ['findAgentDocument'],
  groupAgentBuilderContext: [
    'getAgentDefinition',
    'getGroup',
    'listConnectedConnectorIds',
    'listUninstalledBuiltinIds',
  ],
  planTodo: ['getPlanDocument'],
  revokedDocumentReads: ['findRevokedDocumentReads'],
  topicReferences: ['findTopic', 'listTopicMessages'],
  workspaceContext: ['getWorkspaceContext'],
} as const satisfies Partial<Record<keyof Input, (keyof ContextFactProviders)[]>>;
type Shown = keyof typeof lookups;

export const digest = (value: unknown) => sha256(JSON.stringify(value ?? null)).slice(0, 16);

/**
 * The digest of one of the live facts. Of the documents only those count that a
 * prompt always shows. The rest is a list, which a turn keeps as it started
 * with it, and which can have tens of thousands of rows.
 */
export const digestOf = (name: string, value: unknown) =>
  digest(
    name === 'agentDocuments'
      ? ((value ?? []) as AgentContextDocument[]).filter(
          ({ id, policyLoad }) => !id || (policyLoad ?? 'progressive') !== 'progressive',
        )
      : value,
  );

/** What a later look at the live facts needs to find out what is new. */
export function liveFacts(
  { state, tooling }: CollectedRun,
  input: Input,
  policy: Policy,
): LiveFacts {
  const tools = tooling.toolDiscoveryConfig?.availableTools;
  return {
    attachedFiles: input.hiddenFiles && input.knowledge?.fileContents?.map(({ fileId }) => fileId),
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
      ...Object.fromEntries(
        ([...live, 'documentReferences', 'hiddenFiles', 'topicReferences'] as const).map((name) => [
          name,
          digestOf(name, input[name]),
        ]),
      ),
      policy: digest(policy),
    },
    widgetVersions: policy.widgets.map(({ version }) => version),
  };
}

/** The list of documents a turn started with, whatever summary came since. */
const keptIndex = (snapshot: unknown) => {
  const id = (snapshot as { compressionId?: string } | undefined)?.compressionId;
  return reusablePinnedAgentDocumentIndex({
    messages: id ? [{ id, role: 'compressedGroup' }] : [],
    pinned: snapshot,
  });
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
function stateAfter(turn: Turn, facts: LiveFacts, call?: FinishedCall): AgentState {
  const { run } = turn;
  const state = toolState(turn);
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
    initialContext: { initialContext: { mentionedAgents: facts.mentionedAgents } },
    operationCredentials: facts.credentials,
  });
}

/** What the previous engine looks facts up with. */
export function promptContext(db: LobeChatDatabase, { operation, run }: Turn) {
  const { userId } = operation;
  const workspaceId = operation.workspaceId ?? undefined;
  const visitor = run.principal?.actor?.shareVisitor;
  return {
    agentShareVisitor: visitor,
    messageModel: new MessageModel(db, userId, workspaceId, undefined, {
      includeShareVisitor: !!visitor || !!operation.appContext?.channelBinding,
    }),
    operationId: operation.id,
    serverDB: db,
    stepIndex: 0,
    topicId: operation.topicId ?? undefined,
    userId,
    workspaceId,
  } as RuntimePromptContext;
}

interface LiveQuestion {
  /** The documents are told whether they changed or not. */
  allDocuments?: boolean;
  /** Set when the engine asks because a request shows these. */
  asked?: ContextLook;
  /** The one that just ended. The engine has not written its row yet. */
  call?: FinishedCall;
  /** A document that is gone takes back what the conversation read of it. */
  documents: boolean;
  /** Go shows the to-dos of the start until it is told otherwise. */
  plans: boolean;
}

/** Stands for a call whose result has text of a document. */
const readBefore = ({ agentId, documentId }: { agentId?: string; documentId: string }) => ({
  agentId,
  content: '',
  plugin: {
    apiName: AgentDocumentsApiName.readDocument,
    arguments: JSON.stringify({ id: documentId }),
    identifier: AgentDocumentsIdentifier,
  },
  role: 'tool',
});

interface LiveAnswer {
  found: LiveInput & Partial<Pick<Input, Shown>>;
  /** See `LiveFacts`. Unset when there is nothing new to know of it. */
  shownDocuments?: string;
}

/** Reads the live facts again, the way the next step of the previous engine would. */
async function readLive(
  db: LobeChatDatabase,
  turn: Turn,
  facts: LiveFacts,
  { allDocuments, asked, call, documents, plans }: LiveQuestion,
): Promise<LiveAnswer> {
  const { operation, run, step } = turn;
  const state = stateAfter(turn, facts, call);
  const ctx = promptContext(db, turn);
  const { messageModel } = ctx;

  const messages = [
    // The engine names the few messages that matter. It is asked before every
    // request, so nobody reads the conversation for it.
    ...(asked?.documentReads ?? []).map(readBefore),
    ...(asked?.referring ?? []),
    ...(documents && !asked
      ? await timePart('conversation', () =>
          readConversation({ db, messageModel, userId: operation.userId }, state),
        )
      : []),
    ...(step.currentTodos
      ? [{ content: '', pluginState: { todos: { items: step.currentTodos } }, role: 'tool' }]
      : []),
    ...(call ? [resultMessage(call)] : []),
  ] as UIChatMessage[];

  const providers = timeFunctions(createServerContextFactProviders({ ctx, state }));
  let listed = false as boolean;
  let shownDocuments: string | undefined;
  const wanted = await timePart('factRequest', () =>
    contextFactRequest({
      activeDeviceId: resolveRunActiveDeviceId(state),
      ctx,
      enabledToolIds: asked?.enabledToolIds ?? [
        ...new Set([...facts.enabledIds, ...(state.activatedStepTools ?? []).map(({ id }) => id)]),
      ],
      executionTarget: run.plan?.execution?.target,
      messages,
      state,
      toolDiscoveryConfig: facts.discovery,
    }),
  );
  if (
    call?.request.identifier === GroupAgentBuilderIdentifier &&
    call.request.apiName === GroupAgentBuilderApiName.createGroup &&
    typeof call.result.state?.groupId === 'string'
  )
    wanted.editingGroupId = call.result.state.groupId;

  const known: ContextFactProviders = asked
    ? pick(
        providers,
        (asked.facts ?? []).flatMap((name) => lookups[name as Shown] ?? []),
      )
    : { ...providers, findAgentDocument: undefined };
  const gathered = await gatherContextFacts(wanted, {
    ...known,
    listAgentDocumentChanges: undefined,
    listAgentDocuments:
      known.listAgentDocuments &&
      (async (agentId) => {
        const { threadId, topicId } = operation;
        if (!topicId) return;
        const shown = await providers.readShownDocuments!(agentId);
        const made = digest(shown.rows);
        if (made === facts.shownDocuments && !allDocuments) return;
        const current = await timePart('shownDocuments', () => shown.documents());
        if (digestOf('agentDocuments', current) === facts.sent.agentDocuments && !allDocuments) {
          // Without text to convert, the next look is as quick as it would be with this.
          if (shown.rows.some(({ editorData }) => editorData)) shownDocuments = made;
          return;
        }
        const index = keptIndex(
          await timePart('agentDocumentIndex', () =>
            redisService.agentDocumentIndex.get({
              agentId,
              threadId: threadId ?? undefined,
              topicId,
            }),
          ),
        );
        // Without the list the turn started with, a new one would change the
        // beginning of the prompt.
        if (!index) return;
        listed = true;
        shownDocuments = made;
        return agentDocumentsFromSnapshot(current, index);
      }),
    ...(!plans && { getPlanDocument: undefined }),
    // The engine asks for these before the request, whatever happened until then.
    listSandboxFiles: undefined,
    resolveSandboxPersistence: undefined,
  });
  const input = contextInput(
    {
      ...factsInput(gathered, state),
      planTodo: gathered.step.planTodo,
      toolDiscoveryConfig: gathered.toolDiscoveryConfig,
    } as unknown as ContextInput,
    [],
    facts.discovery,
  );
  if (asked) {
    const { documentReferences, topicReferences } = gathered.step;
    const found = { ...input, documentReferences, topicReferences };
    const names = (asked.facts ?? []).filter((name) =>
      name === 'agentDocuments' ? listed : name in lookups && name !== 'additionalContexts',
    );
    // The entry of the credentials in the list of tools goes with them.
    if (names.includes('additionalVariables') && !facts.credentials)
      names.push('toolDiscoveryNotes');
    return {
      found: Object.fromEntries(names.map((name) => [name, found[name as Shown]])),
      shownDocuments,
    };
  }
  const { agentDocuments, planTodo, revokedDocumentReads, ...others } = Object.fromEntries(
    live.map((name) => [name, input[name]]),
  ) as LiveInput;
  return {
    found: {
      ...others,
      ...(listed && { agentDocuments }),
      ...(plans && { planTodo }),
      ...(documents && { revokedDocumentReads }),
    },
    shownDocuments,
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
 * What changed, without a call of the turn, of the facts that the next request
 * shows. The previous engine read all of them for every request.
 */
export async function shownFacts(db: LobeChatDatabase, turn: Turn, asked: ContextLook) {
  const { operation, run } = turn;
  if (!run.live || !asked.facts?.length) return;
  const { attachedFiles, sent } = run.live;
  const [{ found, shownDocuments }, contexts, hiddenFiles] = await Promise.all([
    readLive(db, turn, run.live, { asked, documents: false, plans: true }),
    // Without a replacement those of the start stay.
    asked.facts.includes('additionalContexts')
      ? timePart('additionalContexts', () => redisService.agentRunContext.get(operation.id))
      : undefined,
    attachedFiles && asked.facts.includes('hiddenFiles')
      ? timePart('hiddenFiles', () =>
          listHiddenAttachments(
            promptContext(db, turn),
            run,
            attachedFiles,
            operation.agentId ?? undefined,
          ),
        )
      : undefined,
  ]);
  const now = Object.entries({
    ...found,
    ...(contexts && { additionalContexts: contexts }),
    ...(hiddenFiles && { hiddenFiles }),
  });
  const changed = now.filter(([name, value]) => digestOf(name, value) !== sent[name]);
  if (changed.length === 0 && !shownDocuments) return;
  return {
    input: Object.fromEntries(changed.map(([name, value]) => [name, value ?? null])),
    live: {
      sent: {
        ...sent,
        ...Object.fromEntries(changed.map(([name, value]) => [name, digestOf(name, value)])),
      },
      ...(shownDocuments && { shownDocuments }),
    },
  };
}

/**
 * What a finished call changed in the materials of its turn. The previous
 * engine looks everything up again before each request. Only tools of LobeHub
 * change any of it, so it is read after those. The sandbox is not part of this: it
 * changes without a call.
 */
export const materialsRefresher = (db: LobeChatDatabase): RefreshMaterials => {
  const refresh = readAfter(db);
  return (call, deployment) =>
    logWhenSlow(
      'The facts were read slowly after a tool',
      slowReadMs,
      () => refresh(call, deployment),
      () => ({ apiName: call.request.apiName, identifier: call.request.identifier }),
    );
};

const readAfter =
  (db: LobeChatDatabase): RefreshMaterials =>
  async (call, deployment) => {
    const { late, operation, request, result, run } = call;
    if (!run.live) return;
    const device = await timePart('pickedDevice', () => pickedDevice(call));
    if (device) await noteFollowUpSettings(db, operation.id, { deviceId: device.id! });
    const facts: LiveFacts = {
      ...run.live,
      // From here on the list is read where it is kept.
      ...(stepChangedCredentials({ payload: { toolCall: request } }) && { credentials: undefined }),
    };
    const [{ found: input, shownDocuments }, policy] = await Promise.all([
      request.source === 'builtin'
        ? readLive(db, onDevice(call, device), facts, {
            // Another call may have told others meanwhile.
            allDocuments: late,
            call,
            documents: request.identifier === AgentDocumentsIdentifier,
            // A child does not touch them, and others may have by the time it ends.
            plans: !late && (request.identifier === LobeAgentIdentifier || !!result.state?.todos),
          })
        : ({ found: {} } as LiveAnswer),
      timePart('policy', () => readPolicy(db, call, facts)),
    ]);

    // Calls that ended meanwhile may have sent other values than this one knows.
    const sent = late ? {} : { ...facts.sent };
    const isNew = (name: string, value: unknown) => {
      const known = sent[name];
      sent[name] = digestOf(name, value);
      return sent[name] !== known;
    };
    const changed = Object.entries(input).flatMap(([name, value]) =>
      isNew(name, value) ? [[name, value ?? null] as const] : [],
    );
    const newPolicy = policy && isNew('policy', policy) ? policy : undefined;
    if (
      changed.length === 0 &&
      !newPolicy &&
      !device &&
      !shownDocuments &&
      facts.credentials === run.live.credentials
    )
      return;

    const next: ToolRunFacts = {
      ...run,
      live: {
        ...facts,
        sent,
        ...(shownDocuments && { shownDocuments }),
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
    const [{ found, shownDocuments }, newPolicy] = await Promise.all([
      readLive(db, onDevice(turn, device), facts, {
        allDocuments: 'agentDocuments' in told,
        documents: 'revokedDocumentReads' in told,
        plans: 'planTodo' in told,
      }),
      patches.some(({ policy }) => policy) ? policyOf(db, turn, facts.widgetVersions) : undefined,
    ]);
    const input = Object.fromEntries(
      Object.entries({ ...told, ...found })
        .filter(([name, value]) => name in told || digestOf(name, value) !== facts.sent[name])
        .map(([name, value]) => [name, value ?? null]),
    );
    const next: ToolRunFacts = {
      ...run,
      live: {
        ...facts,
        sent: {
          ...facts.sent,
          ...Object.fromEntries(
            Object.entries(input).map(([name, value]) => [name, digestOf(name, value)]),
          ),
          ...(newPolicy && { policy: digest(newPolicy) }),
        },
        ...(shownDocuments && { shownDocuments }),
      },
    };
    return {
      ...(device && { device }),
      ...(Object.keys(input).length > 0 && { input }),
      ...(newPolicy && { policy: newPolicy }),
      toolRun: await sealToolRun(deployment, operation.id, next),
    };
  };
