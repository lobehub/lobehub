import {
  AgentRuntime,
  compressContext,
  type CompressionGroupCreateResult,
  type LLMStreamHandlers,
} from '@lobechat/agent-runtime';
import { tryCountRequestPayloadTokens } from '@lobechat/context-engine';
import { CompressionRepository } from '@lobechat/database';
import type { ChatStreamPayload } from '@lobechat/model-runtime';
import type { AgentShareVisitorContext, ModelUsage, UIChatMessage } from '@lobechat/types';
import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm';

import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { idGenerator } from '@/database/utils/idGenerator';
import { notTrashed } from '@/database/utils/softDelete';
import type { ModelMessage, StreamModelRequest } from '@/server/modules/AgentLoop/proto/loop_pb';
import { ServerCompressionTransport } from '@/server/modules/AgentRuntime/adapters/ServerCompressionTransport';
import { ServerLLMTransport } from '@/server/modules/AgentRuntime/adapters/ServerLLMTransport';
import type { RuntimeExecutorContext } from '@/server/modules/AgentRuntime/context';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';

import { MessageService } from '../message';
import { isClosing } from './attempts';
import {
  chooseCompaction,
  type Compaction,
  fitsWithoutReading,
  previewedFiles,
} from './compactionPolicy';
import { type FrozenContext, frozenContext } from './frozenContext';
import { carriesMedia } from './historyMessages';
import { fileUrls, flattenHistory, placeSummaries, readRows } from './historyRows';
import { type HistorySnapshot, readHistory } from './historySnapshot';
import { readHostHooks } from './hostHooks';
import { payloadFor, priorTools } from './modelInput';
import { readModelChannel } from './modelRoute';
import { ToolChanges } from './modelToolChanges';
import { findLaunch } from './planProjection';
import { planServices } from './planServices';
import { compactionFeature } from './protocol';
import { messageScope, type SpineSource } from './spineRows';
import type { LockedTurn } from './state';
import type { TurnStore } from './turnStore';

type Owner = Awaited<ReturnType<TurnStore['dispatch']>>;
type Link = {
  action: string | null;
  group: string | null;
  id: string;
  logicalId: string | null;
  parentId: string | null;
  role: string;
  status: string | null;
  threadId: string | null;
};
type Conversation = {
  history: HistorySnapshot;
  /** Messages of this turn the worker still holds, with their stored rows. */
  live: { link?: Link; message: ModelMessage }[];
  /** Current state of the stored rows, by row id. */
  links: Map<string, Link>;
};

// A summary must not hide a card somebody still has to act on.
const unsettled = new Set(['approved', 'claimed', 'pending']);

/** Text length of a request, or nothing when it carries media. */
function characters(input: StreamModelRequest, tools: { schemaJson: string }[]) {
  if (input.messages.some((item) => carriesMedia(item))) return;
  let size = input.systemRole.length;
  for (const tool of tools) size += JSON.stringify(tool.schemaJson).length + 512;
  for (const item of input.messages) {
    if (item.parts.some((part) => part.kind === 'tool-image')) return;
    size += 32 + item.content.length + item.reasoning.length + item.signature.length;
    for (const part of item.parts) size += part.text.length;
    for (const call of item.toolCalls) size += call.name.length + call.argumentsJson.length;
  }
  return size;
}

const link = sql`${messages.metadata}->'loopLink'`;
const action = sql`${messages.metadata}->'loopAction'`;

export async function readLinks(turn: SpineSource, where?: SQL): Promise<Link[]> {
  return turn.db
    .select({
      action: sql<string | null>`${action}->>'actionId'`,
      group: messages.messageGroupId,
      id: messages.id,
      logicalId: sql<string | null>`${link}->'ids'->>0`,
      parentId: messages.parentId,
      role: messages.role,
      status: sql<string | null>`${action}->>'status'`,
      threadId: messages.threadId,
    })
    .from(messages)
    .where(
      and(
        messageScope(turn),
        eq(messages.topicId, turn.row.topicId!),
        notTrashed(messages.isDeleted),
        where,
      ),
    );
}

/** What a summary is written from. A member can correct a message while the
 * model writes, and the summary would keep the old text for good. */
export async function messageMarks(db: LobeChatDatabase, ids: string[], lock = false) {
  if (!ids.length) return '';
  const query = db
    .select({
      id: messages.id,
      mark: sql<string>`md5(coalesce(${messages.content},''))`,
    })
    .from(messages)
    .where(inArray(messages.id, ids))
    .orderBy(messages.id);
  const rows = await (lock ? query.for('update') : query);
  return JSON.stringify(rows.map(({ id, mark }) => [id, mark]));
}

/** Pair the messages of this turn with the rows they were saved to. Returns
 * nothing while the worker still builds on an older snapshot. */
async function readConversation(
  turn: LockedTurn,
  input: StreamModelRequest,
  history: HistorySnapshot,
): Promise<Conversation | undefined> {
  const { row } = turn;
  const base = history.messages;
  if (base.some((message, index) => message.id !== input.messages[index]?.id)) return;
  const tail = input.messages.slice(base.length);
  const stored = history.rows.filter((item) => item.role !== 'compressedGroup');
  const ids = [
    ...stored.map((item) => item.id),
    ...tail.filter((item) => item.role === 'user' && !item.name).map((item) => item.id),
  ];
  const rows = await readLinks(
    turn,
    or(
      sql`${link}->>'turnId'=${row.id}`,
      sql`${action}->>'ownerTurn'=${row.id}`,
      ids.length ? inArray(messages.id, ids) : undefined,
    ),
  );
  const links = new Map(rows.map((item) => [item.id, item]));
  const answers = new Map(
    rows.flatMap((item) =>
      item.role === 'assistant' && item.logicalId ? [[item.logicalId, item] as const] : [],
    ),
  );
  const tools = new Map(
    rows.flatMap((item) => (item.action ? [[item.action, item] as const] : [])),
  );
  return {
    history,
    links,
    live: tail.map((message) => ({
      message,
      link:
        message.role === 'assistant'
          ? answers.get(message.id)
          : message.role === 'tool'
            ? tools.get(message.id.replace(/\/\d+$/, ''))
            : message.role === 'user' && !message.name
              ? links.get(message.id)
              : undefined,
    })),
  };
}

/** Rows a summary may take in. A call that still waits for a person or a device
 * stays out, together with the message that made it and its other results. */
export function settledRows(rows: UIChatMessage[], links: Map<string, Link>) {
  const kept: UIChatMessage[] = [];
  for (let index = 0; index < rows.length;) {
    let end = index + 1;
    while (rows[end]?.role === 'tool') end++;
    const exchange = rows.slice(index, end);
    if (
      exchange.every(
        (item) =>
          item.role === 'compressedGroup' ||
          (links.has(item.id) &&
            !links.get(item.id)!.group &&
            !unsettled.has(links.get(item.id)!.status ?? '')),
      )
    )
      kept.push(...exchange);
    index = end;
  }
  return kept;
}

/** The stored conversation in the shape the legacy runtime reads it: what the
 * turn started from, then what it has added since. */
async function conversationRows(turn: LockedTurn, { history, live }: Conversation) {
  const { userId } = turn.row;
  const workspaceId = turn.row.workspaceId ?? undefined;
  const { messageModel } = planServices({ db: turn.db, userId, workspaceId }, true);
  const links = live.flatMap(({ link }) => link ?? []);
  const added = links.length
    ? await readRows(links, { messageModel, resolveUrl: fileUrls(turn.db, userId, workspaceId) })
    : [];
  return [...history.rows, ...added];
}

type Inspected = {
  choice: Compaction;
  config: NonNullable<FrozenContext['compression']>;
  conversation: Conversation;
  payload: ChatStreamPayload;
  rows: UIChatMessage[];
  turn: LockedTurn;
};

/** Decide whether this exact request has to be shortened before it is sent. */
export async function inspectCompaction(
  db: LobeChatDatabase,
  store: TurnStore,
  input: StreamModelRequest,
): Promise<Inspected | undefined> {
  if (!input.plan?.features.includes(compactionFeature) || isClosing(input)) return;
  const launch = await findLaunch(db, input.turnId);
  const config = frozenContext(launch?.plan)?.compression;
  if (!launch?.history || !config?.enabled) return;
  const size = characters(input, launch.plan.tools);
  if (size !== undefined && fitsWithoutReading(config, size)) return;

  const payload = await payloadFor(
    { plan: launch.plan },
    // Counting never downloads a tool's image. It is weighed when it is sent.
    {
      ...input,
      messages: input.messages.map((item) =>
        item.parts.some((part) => part.kind === 'tool-image')
          ? { ...item, parts: item.parts.filter((part) => part.kind !== 'tool-image') }
          : item,
      ),
    },
  );
  const accounting = tryCountRequestPayloadTokens({
    messages: payload.messages,
    tools: payload.tools,
  });
  if (!accounting || fitsWithoutReading(config, accounting.total)) return;

  const turn = await store.read(input.turnId);
  if (turn.state.compactedIteration === input.iterationNo) return;
  const history = await readHistory(db, input.turnId, launch.history);
  const conversation = await readConversation(turn, input, history);
  if (!conversation) return;
  const rows = await conversationRows(turn, conversation);
  const choice = await chooseCompaction({
    accounting,
    config,
    messages: flattenHistory(rows),
    model: input.model,
    previewFileIds: history.previewFileIds,
    provider: input.provider,
    tools: payload.tools,
    transport: new ServerCompressionTransport(
      db,
      turn.row.userId,
      turn.row.workspaceId ?? undefined,
    ),
  });
  return choice && { choice, config, conversation, payload, rows, turn };
}

/**
 * Put summaries this turn has already written into its history. A worker can
 * disappear between the business commit and this step, so the groups in the
 * database decide, not the request that wrote them.
 */
export async function adoptSummaries(store: TurnStore, input: StreamModelRequest) {
  return store.rewrite(input, async (turn) => {
    const { db, row } = turn;
    const launch = await findLaunch(db, row.id);
    if (!launch?.history) return false;
    const history = await readHistory(db, row.id, launch.history);
    const present = new Set(history.rows.map((item) => item.id));
    const workspaceId = row.workspaceId ?? undefined;
    const groups = await new CompressionRepository(
      db,
      row.userId,
      workspaceId,
    ).getCompressionGroups(row.topicId!);
    const written = new Set(
      groups.flatMap((group) =>
        group.metadata?.operationId === row.id && group.content?.trim() && !present.has(group.id)
          ? [group.id]
          : [],
      ),
    );
    if (!written.size) return false;
    const conversation = await readConversation(turn, input, history);
    if (!conversation) return false;

    const { messageModel } = planServices({ db, userId: row.userId, workspaceId }, true);
    const nodes = await messageModel.queryMessageGroupNodes(
      row.topicId!,
      undefined,
      undefined,
      undefined,
      { allowShareVisitor: true, skipCompressedMembers: true, viewModelPluginState: true },
    );
    const existing = new Set(groups.map((group) => group.id));
    const summarized = (id?: string) =>
      written.has((id && conversation.links.get(id)?.group) || '');
    const rows = placeSummaries(
      history.rows.filter((item) =>
        item.role === 'compressedGroup' ? existing.has(item.id) : !summarized(item.id),
      ),
      nodes.filter((node) => written.has(node.id)),
    );
    const covered = [...(history.covered ?? [])];
    // A late result is replayed where a step consumed it, and goes with it.
    let consumed: string[] = [];
    for (const { link, message } of conversation.live) {
      if (message.role === 'user' && message.name) {
        consumed.push(message.id);
        continue;
      }
      const gone = summarized(link?.id);
      if (message.role === 'assistant') {
        if (gone) covered.push(...consumed);
        consumed = [];
      }
      if (gone) covered.push(message.id);
    }
    await store.replaceHistory(turn, { covered, previewFileIds: history.previewFileIds, rows });
    return true;
  });
}

/** Shorten long attachments. No model is involved and nothing is summarized. */
export async function previewAttachments(
  store: TurnStore,
  input: StreamModelRequest,
  { config, conversation: { history }, payload, rows }: Inspected,
) {
  const previewFileIds = previewedFiles(
    config,
    flattenHistory(rows),
    payload.tools,
    history.previewFileIds,
  );
  await store.rewrite(input, (turn) =>
    store.replaceHistory(turn, { covered: history.covered, previewFileIds, rows: history.rows }),
  );
}

type SummaryScope = Partial<Pick<Owner, 'agentShare' | 'workspaceId'>> &
  Pick<Owner, 'billingAgentId' | 'operationId' | 'topicId' | 'userId'> & {
    model: string;
    stepIndex: number;
  };

/** The legacy summary request, sent the way this engine reaches every model:
 * from this host, with the credentials that are valid now. */
export class SummaryTransport extends ServerLLMTransport {
  constructor(
    protected readonly db: LobeChatDatabase,
    private readonly scope: SummaryScope,
  ) {
    super({
      agentShareVisitor: scope.agentShare as AgentShareVisitorContext | undefined,
      billingAgentId: scope.billingAgentId,
      operationId: scope.operationId,
      serverDB: db,
      stepIndex: scope.stepIndex,
      topicId: scope.topicId,
      userId: scope.userId,
      workspaceId: scope.workspaceId,
    } as RuntimeExecutorContext);
  }

  protected override async createStreamRuntime(provider: string) {
    const { agentShare, model, userId, workspaceId } = this.scope;
    const channel = await readModelChannel(
      this.db,
      { shareVisitor: !!agentShare, userId, workspaceId: workspaceId ?? null },
      provider,
      model,
    );
    return {
      runtime: await initModelRuntimeFromDB(this.db, userId, provider, workspaceId, channel.read),
      state: undefined,
    };
  }
}

/** Can also repeat the interrupted request byte for byte and append the
 * instruction, so the provider serves everything before it from its cache. */
class StepSummaryTransport extends SummaryTransport {
  constructor(
    db: LobeChatDatabase,
    private readonly owner: Owner,
    private readonly input: StreamModelRequest,
  ) {
    super(db, { ...owner, model: input.model, stepIndex: input.iterationNo });
  }

  override async streamWithContext(
    { appendMessages, provider }: Parameters<ServerLLMTransport['streamWithContext']>[0],
    handlers?: LLMStreamHandlers,
    signal?: AbortSignal,
  ) {
    const [{ runtime }, apiMode, payload] = await Promise.all([
      this.createStreamRuntime(provider),
      this.getResponseApiMode(provider),
      payloadFor(this.owner, this.input),
    ]);
    const changes = await ToolChanges.prepare(
      this.input,
      this.owner,
      payload,
      priorTools(this.input),
    );
    return this.streamCompletion(
      runtime,
      {
        ...payload,
        ...(apiMode && { apiMode }),
        messages: [...payload.messages, ...appendMessages],
        stream: true,
      },
      handlers,
      { ...changes?.options, signal },
    );
  }
}

export type SummaryResult = {
  error?: unknown;
  groupId?: string;
  model?: string;
  provider?: string;
  usage?: ModelUsage;
};

/** Run the legacy compression over the stored conversation. The group reaches
 * the database only with its finished summary. */
export async function summarizeHistory(
  db: LobeChatDatabase,
  store: TurnStore,
  owner: Owner,
  input: StreamModelRequest,
  { choice, conversation, rows, turn }: Inspected,
  signal: AbortSignal,
): Promise<SummaryResult> {
  if (choice.kind !== 'summary') return {};
  const { row } = turn;
  const { userId, workspaceId, topicId } = owner;
  const eligible = settledRows(rows, conversation.links);
  const base = new ServerCompressionTransport(db, userId, workspaceId);
  const service = new MessageService(db, userId, workspaceId);
  const scope = {
    agentId: row.agentId ?? undefined,
    // The sender of a share or a Channel owns the topic together with its owner.
    allowShareVisitor: !!owner.agentShare || !!row.appContext?.channelBinding,
    groupId: row.chatGroupId ?? undefined,
    threadId: row.threadId ?? undefined,
    topicId,
  };
  const messageGroupId = idGenerator('messageGroups');
  let prepared: Awaited<ReturnType<MessageService['prepareCompression']>> | undefined;
  let marks = '';
  const hooks = owner.hasHooks ? await readHostHooks(db, owner.operationId) : undefined;
  const messagesToCompress = flattenHistory(eligible);
  const run = compressContext({
    lifecycle: {
      dispatch: ({ event, type }) => hookDispatcher.dispatch(owner.operationId, type, event, hooks),
      dispatchBeforeToolCall: async () => null,
    },
    operation: {
      agentId: scope.agentId,
      groupId: scope.groupId,
      operationId: owner.operationId,
      stepIndex: input.iterationNo,
      threadId: scope.threadId,
      topicId,
      userId,
      workspaceId,
    },
    transports: {
      compression: {
        buildPrefixInstruction: (value) => base.buildPrefixInstruction(value),
        buildPrompt: (value) => base.buildPrompt(value),
        createGroup: async ({
          messageIds,
          sourceGroupIds,
        }): Promise<CompressionGroupCreateResult> => {
          marks = await messageMarks(db, messageIds);
          prepared = await service.prepareCompression(topicId, messageIds, {
            ...scope,
            sourceGroupIds,
          });
          return {
            existingSummary: prepared.existingSummary,
            messageGroupId,
            messagesToSummarize: prepared.messagesToSummarize,
            signal,
          };
        },
        finalizeGroup: async ({ content }) => {
          const { metadata, selectedIds, sourceGroupIds } = prepared!;
          await service.recheckCompression(topicId, selectedIds, metadata.withheldDocumentReads, {
            ...scope,
            sourceGroupIds,
          });
          await store.rewrite(input, async (locked) => {
            if ((await messageMarks(locked.db, selectedIds, true)) !== marks)
              throw new Error('A message changed while its summary was written');
            const repository = new CompressionRepository(locked.db, userId, workspaceId);
            const group = { content, sourceGroupIds, threadId: scope.threadId, topicId };
            await repository.createCompressionGroup({
              ...group,
              id: messageGroupId,
              messageIds: selectedIds,
              metadata: { ...metadata, operationId: owner.operationId },
            });
            await repository.finalizeCompressionGroup({ ...group, groupId: messageGroupId });
          });
          return {};
        },
        resolveInputRate: (value) => base.resolveInputRate(value),
        resolveModel: () => base.resolveModel(),
      },
      // The finished request is repeated as it is, so there is nothing to build.
      context: { build: async () => ({}) as never },
      llm: new StepSummaryTransport(db, owner, input),
      messages: { findById: async () => undefined, query: async () => eligible } as never,
      stream: {} as never,
    },
  });
  const model = { model: input.model, provider: input.provider };
  const { events } = await run(
    {
      payload: {
        cache: choice.cache,
        cheapModelOnly: choice.cheapModelOnly,
        currentTokenCount: choice.currentTokenCount,
        keepRecentTokens: choice.keepRecentTokens,
        messages: messagesToCompress,
        prefix: {
          ...model,
          payload: { ...model, tools: [] },
        },
      },
      type: 'compress_context',
    },
    AgentRuntime.createInitialState({
      messages: messagesToCompress,
      modelRuntimeConfig: model,
      operationId: owner.operationId,
      origin: { agentId: scope.agentId, threadId: scope.threadId, topicId, workspaceId },
    }),
  );
  for (const event of events) {
    if (event.type === 'compression_error') return { error: event.error };
    if (event.type === 'compression_complete')
      return {
        groupId: event.groupId,
        model: event.model,
        provider: event.provider,
        usage: event.usage,
      };
  }
  return {};
}
