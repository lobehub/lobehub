import { create } from '@bufbuild/protobuf';
import { ToolNameResolver } from '@lobechat/context-engine';
import { type ChatToolPayload, normalizeBuiltinToolIdentifier } from '@lobechat/types';

import { type ModelMessage, ModelMessageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { type Plan, ToolCallSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { attachmentMaterial, readAttachments } from './attachments';
import { composerContent } from './composerContent';
import { messageTimestamp } from './environment';
import { applyFrozenPrompt, frozenContext } from './frozenContext';
import { countHistoryOmissions } from './historyOmissions';
import { readSelectedHistory, type SpineSource } from './spineRows';
import { fenced } from './state';
import { initialToolContent, replayToolEvents } from './toolHistory';

export async function loadSpine(turn: SpineSource, plan?: Plan, selectedHead?: string) {
  const { history } = await loadPromptHistory(turn, plan, selectedHead);
  return applyFrozenPrompt(history, frozenContext(plan));
}

export async function loadPromptHistory(
  turn: SpineSource,
  plan?: Pick<Plan, 'tools'>,
  selectedHead?: string,
) {
  const { db, row, state } = turn;
  const { extended, head, rows, topicId } = await readSelectedHistory(turn, { selectedHead });
  if (!rows.length) return { rows, history: [] };
  const history: ModelMessage[] = [];
  const render = composerContent(row.userId);
  const names = new ToolNameResolver();
  for (const current of rows) {
    const { id, role, parentId, metadata, provider } = current;
    if (!['user', 'assistant', 'tool', 'system'].includes(role)) fenced();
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
                )?.name ??
                names.generate(
                  normalizeBuiltinToolIdentifier(tool.identifier ?? ''),
                  tool.apiName ?? '',
                  tool.type,
                ),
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
  const receiver = row.id ? { id: row.id, startedAt: row.startedAt } : undefined;
  return { rows, history: extended ? replayToolEvents(rows, history, receiver) : history };
}
