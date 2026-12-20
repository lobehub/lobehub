import { create } from '@bufbuild/protobuf';
import { resolveHistoryCount } from '@lobechat/mecha';
import { type ChatToolPayload, type ModelUsage } from '@lobechat/types';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { agentLoopHistory, messagePlugins, messages, threads } from '@/database/schemas';
import { notTrashed } from '@/database/utils/softDelete';
import {
  type ModelMessage,
  ModelMessageSchema,
  type ModelResult,
  type RunRecord,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { type Plan, ToolCallSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { attachmentMaterial, readAttachments } from './attachments';
import { parseUsage, type summarizeAttempts } from './attempts';
import { composerContent } from './composerContent';
import { messageTimestamp } from './environment';
import { countHistoryOmissions, type HistoryOmissions } from './historyOmissions';
import { fenced, invalid, type LockedTurn, sha256 } from './state';
import { closeHistory } from './terminalHistory';
import { threadedSpine } from './threadScope';
import {
  initialToolContent,
  projectNotification,
  restoreToolResults,
  toolDisplay,
} from './toolHistory';
import { toolAppIds } from './toolSessions/app';

type SpineSource = {
  db: LockedTurn['db'];
  historyOmissions?: HistoryOmissions;
  /** Captured by manual compression only. Never part of the persisted Plan. */
  selectionVersions?: Map<string, string>;
  /** Empty standalone previews can expose only the explicit source, even if a tool. */
  sourceOnly?: boolean;
  row: Pick<LockedTurn['row'], 'topicId' | 'userId' | 'workspaceId'> &
    Partial<Pick<LockedTurn['row'], 'appContext' | 'threadId'>>;
  state: Pick<LockedTurn['state'], 'agentShare' | 'branchId' | 'historyCount' | 'child'>;
};
export const selectionVersion = sql<string>`${messages}.xmin::text || '/' || coalesce(${messagePlugins}.xmin::text, '')`;
const scope = ({ row }: SpineSource) =>
  row.workspaceId
    ? eq(messages.workspaceId, row.workspaceId)
    : and(eq(messages.userId, row.userId), isNull(messages.workspaceId));

/** The chain is newest first. Only results already inside the window can
 * pull their parent into it. An older orphan may have an unrelated answer
 * or an entirely different exchange as its nearest assistant ancestor. */
function completesExchange(history: ModelMessage[], limit: number) {
  const parent = history.at(-1);
  if (parent?.role !== 'assistant' || !parent.toolCalls.length) return false;
  const calls = new Set(parent.toolCalls.map(({ id }) => id));
  for (let i = limit - 1; i >= 0 && history[i].role === 'tool'; i--) {
    // An empty ID pairs a legacy anonymous result with an anonymous call.
    if (calls.has(history[i].toolCallId)) return true;
  }
  return false;
}

/** Walk the chosen parent chain in the database. In particular, sibling
 * regenerations and other workspace topics never enter the model request. */
export async function loadSpine(turn: SpineSource, plan?: Plan, selectedHead?: string) {
  const { db, row, state } = turn;
  const head = selectedHead ?? row.appContext?.sourceMessageId;
  if (!row.topicId || !head) fenced();
  const extended = !!state.branchId || !!selectedHead;
  // A preview head has no new user message yet. A real send includes that
  // message in addition to the configured number of historical messages.
  const count = selectedHead ? state.historyCount : resolveHistoryCount(state.historyCount);
  const limit = Math.max(
    selectedHead ? 0 : 1,
    Math.min(turn.sourceOnly ? 1 : 2147483647, count ?? 2147483647),
  );
  if (!limit) return [];
  if (state.child && !row.threadId) fenced();
  const where = and(
    scope(turn),
    eq(messages.topicId, row.topicId),
    notTrashed(messages.isDeleted),
    state.child
      ? eq(messages.threadId, row.threadId!)
      : row.threadId
        ? undefined
        : isNull(messages.threadId),
  );
  // A history limit may land halfway through parallel results. Extend only
  // along the authorized parent chain, through the remaining tool rows and
  // their assistant. A matching call ID on a sibling is never a parent.
  const extend = extended && !turn.sourceOnly;
  const chain =
    row.threadId && !state.child
      ? threadedSpine({ ...row, topicId: row.topicId }, row.threadId, head, limit, extend)
      : sql`WITH RECURSIVE chain(id,parent_id,kind,depth,path) AS (
    SELECT id,parent_id,role,1,ARRAY[id] FROM ${messages} WHERE ${where} AND id=${head}
    UNION ALL
    SELECT messages.id,messages.parent_id,messages.role,chain.depth+1,chain.path||messages.id
      FROM ${messages} JOIN chain ON messages.id=chain.parent_id
      WHERE ${where} AND NOT messages.id=ANY(chain.path)
        AND (chain.depth<${limit} OR
          (${extend} AND chain.kind='tool' AND messages.role IN ('tool','assistant')))
  ) SELECT id,parent_id FROM chain`;
  const rows = await db
    .select({
      ...(turn.selectionVersions && { selectionVersion }),
      ...(turn.historyOmissions && {
        ownRow: sql<boolean>`${messages.userId} = ${row.userId}`,
        privateReasoning: sql<boolean>`coalesce(jsonb_exists(${messages.reasoning}, 'content'), false)`,
        privateSignature: sql<boolean>`coalesce(jsonb_exists(${messages.reasoning}, 'signature'), false)`,
      }),
      content: messages.content,
      id: messages.id,
      metadata: messages.metadata,
      parentId: sql<string | null>`spine.parent_id`,
      provider: messages.provider,
      role: messages.role,
      toolCallId: messagePlugins.toolCallId,
      tools: messages.tools,
    })
    .from(messages)
    .innerJoin(sql`(${chain}) AS spine`, sql`spine.id=${messages.id}`)
    .leftJoin(messagePlugins, eq(messages.id, messagePlugins.id))
    .where(where);
  if (turn.selectionVersions)
    for (const row of rows) turn.selectionVersions.set(row.id, row.selectionVersion!);
  const byId = new Map(rows.map((item) => [item.id, item]));
  let current = byId.get(head);
  if (!current || (!extended && current.role !== 'user')) fenced();
  const history: ModelMessage[] = [];
  const marked: string[] = [];
  const render = composerContent(row.userId);
  while (current) {
    const { id, role, parentId, metadata, provider } = current;
    if (!['user', 'assistant', 'tool', 'system'].includes(role)) fenced();
    if (
      metadata &&
      typeof metadata === 'object' &&
      ((role === 'assistant' && 'loopNotifications' in metadata) ||
        (role === 'tool' && 'operationId' in metadata && !('loopAck' in metadata)))
    )
      marked.push(id);
    const tools = Array.isArray(current.tools) ? (current.tools as ChatToolPayload[]) : [];
    const routeRef =
      metadata &&
      typeof metadata === 'object' &&
      'loopRoute' in metadata &&
      typeof metadata.loopRoute === 'string'
        ? metadata.loopRoute
        : '';
    // Persisted rows belong to a previous generation or to a read-only
    // preview. Matching a provider name and route alone cannot prove that
    // the original signed prefix, policy and parent chain still match.
    // Only the worker's in-flight run records can supply private state.
    history.push(
      create(ModelMessageSchema, {
        role,
        content:
          role === 'tool'
            ? initialToolContent(current.content ?? '', metadata)
            : role === 'user' && extended
              ? await render(current.content ?? '', metadata)
              : (current.content ?? ''),
        ...(extended && {
          id,
          parentId: turn.sourceOnly ? '' : (parentId ?? ''),
          provider: provider ?? '',
          routeRef,
          toolCallId: current.toolCallId ?? '',
          toolCalls: tools.map((tool, index) =>
            create(ToolCallSchema, {
              id: tool.id,
              index,
              argumentsJson: tool.arguments,
              name:
                plan?.tools.find(
                  (t) => t.namespace === tool.identifier && t.apiName === tool.apiName,
                )?.name ?? [tool.identifier, tool.apiName].join('____'),
            }),
          ),
        }),
      }),
    );
    byId.delete(id);
    if (!parentId || (history.length >= limit && (!extend || role !== 'tool'))) break;
    current = byId.get(parentId);
    if (!current && history.length < limit) fenced();
  }
  if (history.length > limit && !completesExchange(history, limit)) {
    if (marked.at(-1) === history.at(-1)?.id) marked.pop();
    history.length = limit;
  }
  if (extended && history.length) {
    if (turn.historyOmissions && !state.agentShare)
      countHistoryOmissions(turn.historyOmissions, rows, new Set(history.map((m) => m.id)));
    const attached = await readAttachments(
      db,
      { ...row, topicId: row.topicId, agentShare: state.agentShare },
      history.map((item) => item.id),
    );
    const byMessage = new Map(history.map((item) => [item.id, item]));
    for (const file of attached) {
      const material = attachmentMaterial(file, file.messageId === head);
      if (material) byMessage.get(file.messageId)?.parts.push(material);
    }
    for (const { id, role, metadata } of rows) {
      const message = byMessage.get(id);
      if (!message || role !== 'user') continue;
      const timestamp = messageTimestamp(id, metadata);
      if (timestamp) message.parts.push(timestamp);
    }
  }
  return restoreToolResults(db, history.reverse(), marked, {
    ...row,
    topicId: row.topicId,
    agentShare: state.agentShare,
  });
}

type UsageEvidence = Awaited<ReturnType<typeof summarizeAttempts>>;
type Write = {
  message: ModelMessage;
  run?: RunRecord;
  runNo: number;
  toolStatus?: string;
  usage?: ModelUsage;
};

function records(result: ModelResult, evidence: UsageEvidence | undefined): Write[] {
  const writes: Write[] = [];
  let last = 0;
  for (const run of result.runs) {
    if (run.runNo <= last) invalid();
    last = run.runNo;
    const attempt = evidence?.attempts.get(run.attemptId);
    if (
      attempt &&
      (attempt.model !== run.model ||
        attempt.provider !== run.provider ||
        attempt.runNo !== run.runNo)
    )
      fenced();
    for (const message of run.inputs) {
      if (!['tool', 'user'].includes(message.role)) invalid();
      writes.push({ message, runNo: run.runNo });
    }
    if (!run.response) continue;
    if (run.response.role !== 'assistant') invalid();
    writes.push({
      message: run.response,
      run,
      runNo: run.runNo,
      usage: attempt?.usage ?? parseUsage(run.usage),
    });
  }
  if (!writes.some((item) => item.run))
    writes.push({
      message: create(ModelMessageSchema, {
        content: result.outputText,
        reasoning: result.reasoning,
        role: 'assistant',
      }),
      runNo: Math.max(1, last),
      usage: evidence?.usage ?? parseUsage(result.usage),
    });
  return writes;
}

/** Keep database IDs under host control. The first response owns the original
 * optimistic ID. Other logical IDs map to real messages in the same transaction. */
export async function persistHistory(
  turn: LockedTurn,
  result: ModelResult,
  plan: Plan | undefined,
  evidence: UsageEvidence | undefined,
  error: unknown,
) {
  const { db, row, state } = turn;
  const source = row.appContext?.sourceMessageId;
  if (!source || !row.topicId) return;
  const where = and(
    eq(messages.id, state.assistantMessageId),
    eq(messages.topicId, row.topicId),
    scope(turn),
    eq(messages.role, 'assistant'),
    eq(messages.parentId, source),
    notTrashed(messages.isDeleted),
  );
  const [placeholder] = await db
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(where)
    .for('update');
  if (!placeholder) return;
  const notifications = new Map<number, ModelMessage[]>();
  const writes = records(result, evidence).filter(({ message, runNo }) => {
    if (message.role !== 'user' || !message.name) return true;
    const events = notifications.get(runNo) ?? [];
    events.push(message);
    notifications.set(runNo, events);
    return false;
  });
  await closeHistory(turn, result, writes);
  const apps =
    plan?.tools.some((t) => t.executor === 'mcp') &&
    writes.some(({ message }) => message.role === 'tool')
      ? await toolAppIds(turn)
      : undefined;
  const links: (typeof agentLoopHistory.$inferInsert)[] = [];
  const plugins: (typeof messagePlugins.$inferInsert)[] = [];
  const inserts: (typeof messages.$inferInsert)[] = [];
  const calls = new Map<string, ChatToolPayload>();
  const base = {
    agentId: row.agentId,
    groupId: row.chatGroupId,
    threadId: row.threadId,
    topicId: row.topicId,
    userId: row.userId,
    workspaceId: row.workspaceId,
  };
  let parentId = source;
  let first = true;
  const lastAssistant = writes.findLastIndex((item) => item.message.role === 'assistant');
  for (const [index, { message, run, runNo, toolStatus, usage }] of writes.entries()) {
    const { role, content, reasoning } = message;
    const logicalId = message.id || [role, runNo, index].join(':');
    const placeholderRow = role === 'assistant' && first;
    const id = placeholderRow
      ? state.assistantMessageId
      : 'msg_' + sha256(JSON.stringify([row.id, logicalId])).slice(0, 18);
    const tools = message.toolCalls.map((call) => {
      const definition = plan?.tools.find((item) => item.name === call.name);
      const tool: ChatToolPayload = {
        id: call.id,
        apiName: definition?.apiName ?? call.name,
        arguments: call.argumentsJson,
        identifier: definition?.namespace ?? call.name,
        type: 'default',
        thoughtSignature: call.signature || undefined,
      };
      calls.set(tool.id, tool);
      return tool;
    });
    const events = role === 'assistant' && run ? notifications.get(runNo) : undefined;
    const display = role === 'tool' ? toolDisplay(content, toolStatus) : undefined;
    const metadata = {
      loopRoute: message.routeRef || plan?.route?.routeRef,
      ...(role === 'assistant' &&
        index === lastAssistant &&
        state.branchId && { loopHistoryRev: state.historyRev + 1 }),
      ...(role !== 'user' && { operationId: row.id }),
      ...(events && { loopNotifications: true }),
      ...(display?.ack && { loopAck: display.ack }),
    };
    const values = {
      content: display?.content ?? content,
      createdAt: new Date(placeholder.createdAt.getTime() + index),
      error: index === lastAssistant ? error : null,
      model: role === 'assistant' ? run?.model || row.model : null,
      parentId,
      provider: role === 'assistant' ? run?.provider || row.provider : null,
      reasoning:
        reasoning || message.signature
          ? { content: reasoning, signature: message.signature || undefined }
          : null,
      tools: tools.length ? tools : null,
      updatedAt: new Date(),
      usage,
    };
    if (placeholderRow) {
      await db
        .update(messages)
        .set({
          ...values,
          ...(state.branchId && {
            metadata: sql`COALESCE(${messages.metadata},'{}'::jsonb) ||
        ${JSON.stringify(metadata)}::jsonb`,
          }),
        })
        .where(where);
      first = false;
    } else {
      const item = {
        ...base,
        ...values,
        id,
        role,
        metadata,
      };
      if (first) {
        // A user steer can precede the original placeholder. The FK must
        // already exist before the placeholder's parent can be switched.
        await db.insert(messages).values(item);
      } else inserts.push(item);
    }
    if (role === 'tool') {
      const call = calls.get(message.toolCallId);
      plugins.push({
        id,
        userId: row.userId,
        workspaceId: row.workspaceId,
        toolCallId: message.toolCallId,
        identifier: call?.identifier,
        apiName: call?.apiName,
        arguments: call?.arguments,
        type: call?.type,
        state: apps?.has(logicalId.split('/')[0])
          ? { ...display?.state, loopMcpApp: true }
          : display?.state,
        error: display?.error,
      });
    }
    if (state.branchId) links.push({ logicalId, messageId: id, runNo, turnId: row.id });
    for (const event of events ?? [])
      links.push({ logicalId: 'event:' + event.id, messageId: id, runNo, turnId: row.id });
    parentId = id;
  }
  // Bound the number of SQL bind variables for long runs.
  for (let i = 0; i < inserts.length; i += 500)
    await db.insert(messages).values(inserts.slice(i, i + 500));
  for (let i = 0; i < plugins.length; i += 500)
    await db.insert(messagePlugins).values(plugins.slice(i, i + 500));
  // The parent tool row only exists once history commits. Link the child's
  // thread to it by immutable call id, including for parallel children.
  for (const plugin of plugins) {
    if (!plugin.toolCallId || !['callSubAgent', 'callAgent'].includes(plugin.apiName ?? ''))
      continue;
    await db
      .update(threads)
      .set({ sourceMessageId: plugin.id })
      .where(
        and(
          eq(threads.topicId, row.topicId),
          eq(threads.userId, row.userId),
          sql`${threads.metadata}->>'loopParentTurn'=${row.id}`,
          sql`${threads.metadata}->>'sourceToolCallId'=${plugin.toolCallId}`,
        ),
      );
  }
  for (let i = 0; i < links.length; i += 500)
    await db.insert(agentLoopHistory).values(links.slice(i, i + 500));
  for (const events of notifications.values())
    for (const event of events) await projectNotification(turn, event);
  return parentId;
}
