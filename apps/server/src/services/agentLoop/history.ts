import { create } from '@bufbuild/protobuf';
import { LOADING_FLAT } from '@lobechat/const';
import {
  type ChatToolPayload,
  type DBMessageItem,
  type MessagePluginItem,
  type ModelUsage,
} from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { link } from '@/database/models/agentTurn/messageLinks';
import { messagePlugins, messages, threads } from '@/database/schemas';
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
import { registerBuiltinWorks } from './builtinWork';
import { composerContent } from './composerContent';
import { messageTimestamp } from './environment';
import { countHistoryOmissions } from './historyOmissions';
import { messageScope, readSelectedHistory, type SpineSource } from './spineRows';
import { fenced, invalid, type LockedTurn, sha256 } from './state';
import { closeHistory } from './terminalHistory';
import {
  initialToolContent,
  projectNotification,
  restoreToolResults,
  toolDisplay,
} from './toolHistory';
import { toolAppIds } from './toolSessions/app';

export async function loadSpine(turn: SpineSource, plan?: Plan, selectedHead?: string) {
  const { db, row, state } = turn;
  const { extended, head, rows, topicId } = await readSelectedHistory(turn, { selectedHead });
  if (!rows.length) return [];
  const history: ModelMessage[] = [];
  const marked: string[] = [];
  const render = composerContent(row.userId);
  for (const current of rows) {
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
    // Only the worker's in-flight iteration records can supply private state.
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
  }
  if (extended && history.length) {
    if (turn.historyOmissions && !state.agentShare)
      countHistoryOmissions(turn.historyOmissions, rows, new Set(history.map((m) => m.id)));
    const attached = await readAttachments(
      db,
      { ...row, topicId, agentShare: state.agentShare },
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
  return restoreToolResults(db, history, marked, {
    ...row,
    topicId,
    agentShare: state.agentShare,
  });
}

type UsageEvidence = Awaited<ReturnType<typeof summarizeAttempts>>;
type Write = {
  message: ModelMessage;
  run?: RunRecord;
  iterationNo: number;
  toolStatus?: string;
  usage?: ModelUsage;
};

function records(result: ModelResult, evidence: UsageEvidence | undefined): Write[] {
  const writes: Write[] = [];
  let last = 0;
  for (const run of result.runs) {
    if (run.iterationNo <= last) invalid();
    last = run.iterationNo;
    const attempt = evidence?.attempts.get(run.attemptId);
    if (
      attempt &&
      (attempt.model !== run.model ||
        attempt.provider !== run.provider ||
        attempt.iterationNo !== run.iterationNo)
    )
      fenced();
    for (const message of run.inputs) {
      if (!['tool', 'user'].includes(message.role)) invalid();
      writes.push({ message, iterationNo: run.iterationNo });
    }
    if (!run.response) continue;
    if (run.response.role !== 'assistant') invalid();
    writes.push({
      message: run.response,
      run,
      iterationNo: run.iterationNo,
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
      iterationNo: Math.max(1, last),
      usage: evidence?.usage ?? parseUsage(result.usage),
    });
  return writes;
}

type ToolWrite = Pick<
  MessagePluginItem,
  'id' | 'apiName' | 'identifier' | 'arguments' | 'userId'
> & {
  type?: string;
  toolCallId: string;
  workspaceId: string | null;
  state: unknown;
  error: unknown;
};
type HistoryWrite = Pick<
  DBMessageItem,
  | 'agentId'
  | 'content'
  | 'createdAt'
  | 'id'
  | 'model'
  | 'parentId'
  | 'provider'
  | 'reasoning'
  | 'role'
  | 'threadId'
  | 'topicId'
  | 'updatedAt'
  | 'usage'
  | 'userId'
  | 'workspaceId'
> & {
  error: unknown;
  groupId: string | null;
  metadata: Record<string, unknown>;
  tools: ChatToolPayload[] | null;
};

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
    messageScope(turn),
    eq(messages.role, 'assistant'),
    eq(messages.parentId, source),
    notTrashed(messages.isDeleted),
  );
  if (state.accessRevoked) {
    await db
      .update(messages)
      .set({ content: '' })
      .where(and(where, eq(messages.content, LOADING_FLAT)));
    return;
  }
  const [placeholder] = await db
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(where)
    .for('update');
  if (!placeholder) return;
  const notifications = new Map<number, ModelMessage[]>();
  const writes = records(result, evidence).filter(({ message, iterationNo }) => {
    if (message.role !== 'user' || !message.name) return true;
    const events = notifications.get(iterationNo) ?? [];
    events.push(message);
    notifications.set(iterationNo, events);
    return false;
  });
  await closeHistory(turn, result, writes);
  const apps =
    plan?.tools.some((t) => t.executor === 'mcp') &&
    writes.some(({ message }) => message.role === 'tool')
      ? await toolAppIds(turn)
      : undefined;
  const plugins: ToolWrite[] = [];
  const originalCards = new Map<string, { id: string; toolCallId: string }>();
  const inserts: HistoryWrite[] = [];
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
  for (const [index, { message, run, iterationNo, toolStatus, usage }] of writes.entries()) {
    const { role, content, reasoning } = message;
    const logicalId = message.id || [role, iterationNo, index].join(':');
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
    const events = role === 'assistant' && run ? notifications.get(iterationNo) : undefined;
    const display = role === 'tool' ? toolDisplay(content, toolStatus) : undefined;
    const metadata = {
      ...(state.branchId && {
        loopLink: link(
          { logicalId, iterationNo, turnId: row.id },
          events?.map((e) => e.id),
        ),
      }),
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
      const [actionId, revision] = logicalId.split('/');
      if (actionId && revision && !revision.startsWith('reuse-') && !originalCards.has(actionId))
        originalCards.set(actionId, { id, toolCallId: message.toolCallId });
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
    parentId = id;
  }
  // Bound the number of SQL bind variables for long turns.
  for (let i = 0; i < inserts.length; i += 500)
    await db.insert(messages).values(inserts.slice(i, i + 500));
  for (let i = 0; i < plugins.length; i += 500)
    await db.insert(messagePlugins).values(plugins.slice(i, i + 500));
  if (plan?.tools.some((tool) => tool.executor === 'adapter'))
    await registerBuiltinWorks(turn, originalCards, evidence);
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
  for (const events of notifications.values())
    for (const event of events) await projectNotification(turn, event);
  return parentId;
}
